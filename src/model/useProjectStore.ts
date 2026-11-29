import { useCallback, useMemo, useState } from 'react';
import {
  computeCalibration,
  resizeWallFromStart,
} from '../geometry/math';
import { detectRooms } from '../geometry/rooms';
import {
  validateFloorObject,
  validateOpening,
  validateRecalibrationOpenings,
  validateWall,
  validateWallUpdateWithOpenings,
} from '../geometry/validation';
import { getCatalogItem } from './catalog';
import {
  createBlankProject,
  createDemoMallProject,
  createEntityId,
  createPdfProject,
  DEFAULT_DOOR_HEIGHT_METERS,
  DEFAULT_DOOR_SILL_METERS,
  DEFAULT_DOOR_WIDTH_METERS,
  DEFAULT_WALL_HEIGHT_METERS,
  DEFAULT_WALL_THICKNESS_METERS,
  DEFAULT_WINDOW_HEIGHT_METERS,
  DEFAULT_WINDOW_SILL_METERS,
  DEFAULT_WINDOW_WIDTH_METERS,
} from './defaults';
import type {
  DetectedWallSegment,
  FloorBackground,
  FloorObject,
  FurnitureKind,
  Opening,
  OpeningType,
  Point2D,
  RoomForgeProject,
  SelectionTarget,
  ToolMode,
  ValidationResult,
  Wall,
} from './types';

const MAX_HISTORY = 40;

export interface ProjectActionFeedback {
  ok: boolean;
  error?: string;
}

export function useProjectStore(initialProject?: RoomForgeProject) {
  const [project, setProject] = useState<RoomForgeProject>(
    () => initialProject ?? createBlankProject('Новый проект'),
  );
  const [isDirty, setIsDirty] = useState(false);
  const [selection, setSelection] = useState<SelectionTarget>(null);
  const [tool, setTool] = useState<ToolMode>('select');
  const [activeCatalogKind, setActiveCatalogKind] = useState<FurnitureKind>('shelf');

  const [past, setPast] = useState<RoomForgeProject[]>([]);
  const [future, setFuture] = useState<RoomForgeProject[]>([]);

  const commitChange = useCallback((updater: (prev: RoomForgeProject) => RoomForgeProject) => {
    setProject((prev) => {
      const next = updater(prev);
      if (next === prev) return prev;
      setPast((h) => [...h.slice(-(MAX_HISTORY - 1)), prev]);
      setFuture([]);
      setIsDirty(true);
      return next;
    });
  }, []);

  const undo = useCallback(() => {
    setPast((prevPast) => {
      if (prevPast.length === 0) return prevPast;
      const previous = prevPast[prevPast.length - 1];
      setProject((current) => {
        setFuture((f) => [current, ...f.slice(0, MAX_HISTORY - 1)]);
        return previous;
      });
      setIsDirty(true);
      setSelection(null);
      return prevPast.slice(0, -1);
    });
  }, []);

  const redo = useCallback(() => {
    setFuture((prevFuture) => {
      if (prevFuture.length === 0) return prevFuture;
      const nextProj = prevFuture[0];
      setProject((current) => {
        setPast((p) => [...p.slice(-(MAX_HISTORY - 1)), current]);
        return nextProj;
      });
      setIsDirty(true);
      setSelection(null);
      return prevFuture.slice(1);
    });
  }, []);

  const replaceProject = useCallback((nextProject: RoomForgeProject, markDirty = false) => {
    setProject(nextProject);
    setPast([]);
    setFuture([]);
    setSelection(null);
    setIsDirty(markDirty);
  }, []);

  const createNewBlank = useCallback(
    (name = 'Новый проект') => {
      replaceProject(createBlankProject(name), false);
      setTool('wall');
    },
    [replaceProject],
  );

  const loadDemoProject = useCallback(() => {
    replaceProject(createDemoMallProject(), false);
    setTool('select');
  }, [replaceProject]);

  const loadPdfAsNewProject = useCallback(
    (name: string, background: FloorBackground) => {
      replaceProject(createPdfProject(name, background), true);
      setTool('calibrate');
    },
    [replaceProject],
  );

  const markSaved = useCallback(() => {
    setIsDirty(false);
  }, []);

  const renameProject = useCallback(
    (newName: string) => {
      const trimmed = newName.trim();
      if (!trimmed) return;
      commitChange((prev) => ({ ...prev, name: trimmed }));
    },
    [commitChange],
  );

  // --- Стены ---
  const addWall = useCallback(
    (
      start: Point2D,
      end: Point2D,
      thicknessMeters = DEFAULT_WALL_THICKNESS_METERS,
      heightMeters = DEFAULT_WALL_HEIGHT_METERS,
    ): ProjectActionFeedback & { wallId?: string } => {
      const wall: Wall = {
        id: createEntityId('wall'),
        start: { x: start.x, y: start.y },
        end: { x: end.x, y: end.y },
        thicknessMeters,
        heightMeters,
      };
      const check = validateWall(wall, project.floor.calibration);
      if (!check.valid) return { ok: false, error: check.error };

      commitChange((prev) => ({
        ...prev,
        floor: {
          ...prev.floor,
          walls: [...prev.floor.walls, wall],
        },
      }));
      setSelection({ type: 'wall', id: wall.id });
      return { ok: true, wallId: wall.id };
    },
    [project.floor.calibration, commitChange],
  );

  const updateWall = useCallback(
    (wallId: string, patch: Partial<Omit<Wall, 'id'>>): ValidationResult => {
      const current = project.floor.walls.find((w) => w.id === wallId);
      if (!current) return { valid: false, error: 'Стена не найдена.' };
      const updated: Wall = {
        ...current,
        ...patch,
        start: patch.start ? { ...patch.start } : current.start,
        end: patch.end ? { ...patch.end } : current.end,
      };
      const check = validateWallUpdateWithOpenings(
        updated,
        project.floor.openings,
        project.floor.calibration,
      );
      if (!check.valid) return check;

      commitChange((prev) => ({
        ...prev,
        floor: {
          ...prev.floor,
          walls: prev.floor.walls.map((w) => (w.id === wallId ? updated : w)),
        },
      }));
      return { valid: true };
    },
    [project.floor.walls, project.floor.openings, project.floor.calibration, commitChange],
  );

  const setWallLengthMeters = useCallback(
    (wallId: string, newLengthMeters: number): ValidationResult => {
      if (!project.floor.calibration) {
        return {
          valid: false,
          error: 'Сначала откалибруйте масштаб, чтобы задавать длину в метрах.',
        };
      }
      if (!Number.isFinite(newLengthMeters) || newLengthMeters <= 0) {
        return { valid: false, error: 'Длина стены должна быть положительным числом.' };
      }
      const wall = project.floor.walls.find((w) => w.id === wallId);
      if (!wall) return { valid: false, error: 'Стена не найдена.' };

      const nextEnd = resizeWallFromStart(wall, newLengthMeters, project.floor.calibration);
      return updateWall(wallId, { end: nextEnd });
    },
    [project.floor.calibration, project.floor.walls, updateWall],
  );

  const deleteWall = useCallback(
    (wallId: string) => {
      commitChange((prev) => ({
        ...prev,
        floor: {
          ...prev.floor,
          walls: prev.floor.walls.filter((w) => w.id !== wallId),
          openings: prev.floor.openings.filter((o) => o.wallId !== wallId),
        },
      }));
      setSelection((sel) => (sel?.id === wallId ? null : sel));
    },
    [commitChange],
  );

  const applyRecognizedWalls = useCallback(
    (segments: DetectedWallSegment[]) => {
      if (segments.length === 0) return;
      const newWalls: Wall[] = [];
      for (const seg of segments) {
        const candidate: Wall = {
          id: createEntityId('wall'),
          start: { x: seg.start.x, y: seg.start.y },
          end: { x: seg.end.x, y: seg.end.y },
          thicknessMeters: DEFAULT_WALL_THICKNESS_METERS,
          heightMeters: DEFAULT_WALL_HEIGHT_METERS,
        };
        const check = validateWall(candidate, project.floor.calibration);
        if (check.valid) {
          newWalls.push(candidate);
        }
      }
      if (newWalls.length === 0) return;
      commitChange((prev) => ({
        ...prev,
        floor: {
          ...prev.floor,
          walls: [...prev.floor.walls, ...newWalls],
        },
      }));
    },
    [project.floor.calibration, commitChange],
  );

  // --- Проёмы (двери и окна) ---
  const addOpening = useCallback(
    (wallId: string, type: OpeningType, positionRatio: number): ProjectActionFeedback => {
      const wall = project.floor.walls.find((w) => w.id === wallId);
      const opening: Opening = {
        id: createEntityId(type),
        wallId,
        type,
        positionRatio,
        widthMeters: type === 'door' ? DEFAULT_DOOR_WIDTH_METERS : DEFAULT_WINDOW_WIDTH_METERS,
        heightMeters: type === 'door' ? DEFAULT_DOOR_HEIGHT_METERS : DEFAULT_WINDOW_HEIGHT_METERS,
        sillHeightMeters: type === 'door' ? DEFAULT_DOOR_SILL_METERS : DEFAULT_WINDOW_SILL_METERS,
      };
      const check = validateOpening(
        opening,
        wall,
        project.floor.openings,
        project.floor.calibration,
      );
      if (!check.valid) return { ok: false, error: check.error };

      commitChange((prev) => ({
        ...prev,
        floor: {
          ...prev.floor,
          openings: [...prev.floor.openings, opening],
        },
      }));
      setSelection({ type: 'opening', id: opening.id });
      return { ok: true };
    },
    [project.floor.walls, project.floor.openings, project.floor.calibration, commitChange],
  );

  const updateOpening = useCallback(
    (openingId: string, patch: Partial<Omit<Opening, 'id' | 'wallId' | 'type'>>): ValidationResult => {
      const current = project.floor.openings.find((o) => o.id === openingId);
      if (!current) return { valid: false, error: 'Проём не найден.' };
      const wall = project.floor.walls.find((w) => w.id === current.wallId);
      const updated: Opening = { ...current, ...patch };
      const check = validateOpening(
        updated,
        wall,
        project.floor.openings,
        project.floor.calibration,
      );
      if (!check.valid) return check;

      commitChange((prev) => ({
        ...prev,
        floor: {
          ...prev.floor,
          openings: prev.floor.openings.map((o) => (o.id === openingId ? updated : o)),
        },
      }));
      return { valid: true };
    },
    [project.floor.openings, project.floor.walls, project.floor.calibration, commitChange],
  );

  const deleteOpening = useCallback(
    (openingId: string) => {
      commitChange((prev) => ({
        ...prev,
        floor: {
          ...prev.floor,
          openings: prev.floor.openings.filter((o) => o.id !== openingId),
        },
      }));
      setSelection((sel) => (sel?.id === openingId ? null : sel));
    },
    [commitChange],
  );

  // --- Мебель и оборудование ---
  const addObject = useCallback(
    (kind: FurnitureKind, position: Point2D, rotationRadians = 0): ProjectActionFeedback => {
      const spec = getCatalogItem(kind);
      const obj: FloorObject = {
        id: createEntityId('object'),
        kind,
        position: { x: position.x, y: position.y },
        rotationRadians: Number.isFinite(rotationRadians) ? rotationRadians : 0,
        widthMeters: spec.defaultWidthMeters,
        depthMeters: spec.defaultDepthMeters,
        heightMeters: spec.defaultHeightMeters,
      };
      const check = validateFloorObject(obj);
      if (!check.valid) return { ok: false, error: check.error };

      commitChange((prev) => ({
        ...prev,
        floor: {
          ...prev.floor,
          objects: [...prev.floor.objects, obj],
        },
      }));
      setSelection({ type: 'object', id: obj.id });
      return { ok: true };
    },
    [commitChange],
  );

  const updateObject = useCallback(
    (objectId: string, patch: Partial<Omit<FloorObject, 'id'>>): ValidationResult => {
      const current = project.floor.objects.find((o) => o.id === objectId);
      if (!current) return { valid: false, error: 'Объект не найден.' };
      const updated: FloorObject = {
        ...current,
        ...patch,
        position: patch.position ? { ...patch.position } : current.position,
      };
      const check = validateFloorObject(updated);
      if (!check.valid) return check;

      if (
        updated.kind === current.kind &&
        Math.abs(updated.widthMeters - current.widthMeters) < 1e-6 &&
        Math.abs(updated.depthMeters - current.depthMeters) < 1e-6 &&
        Math.abs(updated.heightMeters - current.heightMeters) < 1e-6 &&
        Math.abs(updated.rotationRadians - current.rotationRadians) < 1e-6 &&
        Math.abs(updated.position.x - current.position.x) < 1e-6 &&
        Math.abs(updated.position.y - current.position.y) < 1e-6
      ) {
        return { valid: true };
      }

      commitChange((prev) => ({
        ...prev,
        floor: {
          ...prev.floor,
          objects: prev.floor.objects.map((o) => (o.id === objectId ? updated : o)),
        },
      }));
      return { valid: true };
    },
    [project.floor.objects, commitChange],
  );

  const deleteObject = useCallback(
    (objectId: string) => {
      commitChange((prev) => ({
        ...prev,
        floor: {
          ...prev.floor,
          objects: prev.floor.objects.filter((o) => o.id !== objectId),
        },
      }));
      setSelection((sel) => (sel?.id === objectId ? null : sel));
    },
    [commitChange],
  );

  // --- Калибровка и повторная калибровка ---
  const applyCalibration = useCallback(
    (pointA: Point2D, pointB: Point2D, distanceMeters: number): ValidationResult => {
      const res = computeCalibration(pointA, pointB, distanceMeters);
      if (!res.ok) return { valid: false, error: res.error };

      // Проверяем, что все существующие проёмы остаются допустимыми в новом масштабе
      const openingsCheck = validateRecalibrationOpenings(
        project.floor.walls,
        project.floor.openings,
        res.calibration,
      );
      if (!openingsCheck.valid) {
        return openingsCheck;
      }

      // Координаты стен и объектов сохраняются в единицах сцены (следуют плану),
      // а физические габариты объектов и толщины/высоты стен остаются в метрах.
      commitChange((prev) => ({
        ...prev,
        floor: {
          ...prev.floor,
          calibration: res.calibration,
        },
      }));
      return { valid: true };
    },
    [project.floor.walls, project.floor.openings, commitChange],
  );

  // Автоматический расчёт замкнутых помещений и площадей
  const roomDetection = useMemo(
    () => detectRooms(project.floor.walls, project.floor.calibration),
    [project.floor.walls, project.floor.calibration],
  );

  return {
    project,
    isDirty,
    selection,
    setSelection,
    tool,
    setTool,
    activeCatalogKind,
    setActiveCatalogKind,
    canUndo: past.length > 0,
    canRedo: future.length > 0,
    undo,
    redo,
    replaceProject,
    createNewBlank,
    loadDemoProject,
    loadPdfAsNewProject,
    markSaved,
    renameProject,
    addWall,
    updateWall,
    setWallLengthMeters,
    deleteWall,
    applyRecognizedWalls,
    addOpening,
    updateOpening,
    deleteOpening,
    addObject,
    updateObject,
    deleteObject,
    applyCalibration,
    rooms: roomDetection.rooms,
    roomWarnings: roomDetection.warnings,
  };
}
