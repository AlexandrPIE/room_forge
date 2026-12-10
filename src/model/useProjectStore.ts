import { useCallback, useMemo, useState } from 'react';
import {
  computeCalibration,
  resizeWallFromStart,
} from '../geometry/math';
import {
  buildRecognizedFloorAdditions,
  type RecognizedFloorAdditions,
} from '../geometry/recognitionImport';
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
  DetectedOpening,
  DetectedWallSegment,
  FloorBackground,
  FloorCalibration,
  FloorData,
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
    (name: string, background: FloorBackground, calibration: FloorCalibration | null = null) => {
      // Уверенная автокалибровка задаётся сразу при создании проекта (один шаг, без истории)
      replaceProject(createPdfProject(name, background, calibration), true);
      setTool(calibration ? 'select' : 'calibrate');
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

  /**
   * Переносит подтверждённое распознавание в модель одним шагом истории: стены (с толщиной
   * по растру при известном масштабе) и проёмы. Каждая стена и каждый проём проходят валидацию;
   * не прошедшие проверку проёмы пропускаются и учитываются в `openingsSkipped`.
   */
  const applyRecognizedWalls = useCallback(
    (
      segments: DetectedWallSegment[],
      openings: DetectedOpening[] = [],
    ): RecognizedFloorAdditions | null => {
      if (segments.length === 0) return null;
      const additions = buildRecognizedFloorAdditions(
        segments,
        openings,
        project.floor.calibration,
        createEntityId,
      );
      if (additions.walls.length === 0) return additions;
      commitChange((prev) => ({
        ...prev,
        floor: {
          ...prev.floor,
          walls: [...prev.floor.walls, ...additions.walls],
          openings: [...prev.floor.openings, ...additions.openings],
        },
      }));
      return additions;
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

  /**
   * Применяет готовый масштаб (например, найденный автокалибровкой по тексту PDF).
   * Те же правила, что у калибровки по двум точкам: положительный конечный масштаб
   * и проверка, что все проёмы остаются допустимыми.
   */
  const applyCalibrationValue = useCallback(
    (calibration: FloorCalibration): ValidationResult => {
      const mpu = calibration.metersPerUnit;
      if (!Number.isFinite(mpu) || mpu <= 0 || mpu > 1000) {
        return { valid: false, error: 'Найденный масштаб некорректен. Выполните калибровку по двум точкам.' };
      }
      const openingsCheck = validateRecalibrationOpenings(
        project.floor.walls,
        project.floor.openings,
        calibration,
      );
      if (!openingsCheck.valid) return openingsCheck;
      commitChange((prev) => ({
        ...prev,
        floor: { ...prev.floor, calibration: { ...calibration } },
      }));
      return { valid: true };
    },
    [project.floor.walls, project.floor.openings, commitChange],
  );

  /**
   * Заменяет этаж планом, построенным ИИ-ассистентом (`buildFloorFromSpec`), одним шагом
   * истории: Undo возвращает прежний план целиком. Каждая стена, проём и объект ещё раз
   * проходят проверку `validation.ts`; при любой ошибке проект не меняется.
   */
  const applyGeneratedFloor = useCallback(
    (name: string, floor: FloorData): ValidationResult => {
      const calibration = floor.calibration;
      if (!calibration || !(calibration.metersPerUnit > 0) || floor.background !== null) {
        return { valid: false, error: 'План ассистента должен быть в метрах и без PDF-подложки.' };
      }
      if (floor.walls.length === 0) return { valid: false, error: 'В плане ассистента нет стен.' };
      const wallById = new Map<string, Wall>();
      for (const wall of floor.walls) {
        const res = validateWall(wall, calibration);
        if (!res.valid) return res;
        if (wallById.has(wall.id)) return { valid: false, error: 'Повторяющийся идентификатор стены.' };
        wallById.set(wall.id, wall);
      }
      const checked: Opening[] = [];
      for (const opening of floor.openings) {
        const res = validateOpening(
          opening,
          wallById.get(opening.wallId),
          checked.filter((o) => o.wallId === opening.wallId),
          calibration,
        );
        if (!res.valid) return res;
        checked.push(opening);
      }
      for (const obj of floor.objects) {
        const res = validateFloorObject(obj);
        if (!res.valid) return res;
      }
      commitChange((prev) => ({
        ...prev,
        name: name.trim() || prev.name,
        floor: {
          background: null,
          calibration: { metersPerUnit: calibration.metersPerUnit },
          walls: floor.walls.map((w) => ({ ...w, start: { ...w.start }, end: { ...w.end } })),
          openings: floor.openings.map((o) => ({ ...o })),
          objects: floor.objects.map((o) => ({ ...o, position: { ...o.position } })),
        },
      }));
      setSelection(null);
      setTool('select');
      return { valid: true };
    },
    [commitChange],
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
    applyCalibrationValue,
    applyGeneratedFloor,
    rooms: roomDetection.rooms,
    roomWarnings: roomDetection.warnings,
  };
}
