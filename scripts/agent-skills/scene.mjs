import test from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { buildFloorSceneGroup, createArchitecturalMaterials, disposeArchitecturalMaterials,
  disposeGroupGeometries } from '../../src/three/sceneBuilder.ts'
import { createFurnitureMaterials, disposeFurnitureMaterials } from '../../src/three/furnitureMesh.ts'
import { validateRecalibrationOpenings } from '../../src/geometry/validation.ts'

function close(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-5, actual + ' vs ' + expected)
}
const wall = { id: 'W', start: { x: 2, y: 3 }, end: { x: 8, y: 11 }, heightMeters: 3, thicknessMeters: 0.2 }
const table = { id: 'T', kind: 'table', position: { x: 4, y: 7 }, rotationRadians: 0.71,
  widthMeters: 1.6, depthMeters: 0.8, heightMeters: 0.9 }
const openings = ['door','window'].map((type, i) => ({ id: type, type, wallId: 'W',
  positionRatio: i ? 0.7 : 0.25, heightMeters: i ? 1 : 2, widthMeters: 1, sillHeightMeters: i ? 0.9 : 0 }))
for (const m of [1, 0.75]) test('angled wall, openings and furniture at m=' + m, () => {
  const floor = { calibration: { metersPerUnit: m }, background: null, walls: [wall], openings, objects: [table] }
  const arch = createArchitecturalMaterials(false, null), furn = createFurnitureMaterials(false)
  const { group, bounds, furnitureGroups, wallGroups } = buildFloorSceneGroup(floor, [], null, arch, furn, false)
  try {
    group.updateMatrixWorld(true)
    close(bounds.centerX, 5*m)
    close(bounds.centerZ, 7*m)
    const mesh = wallGroups[0].children.find(child => child.geometry?.type === 'ExtrudeGeometry')
    assert.ok(mesh)
    const length = 10*m
    for (const [x, pt] of [[0,wall.start],[length,wall.end]]) {
      const end = mesh.localToWorld(new THREE.Vector3(x,0,0))
      close(end.x, pt.x*m - bounds.centerX)
      close(end.z, pt.y*m - bounds.centerZ)
    }
    mesh.geometry.computeBoundingBox()
    const { min, max } = mesh.geometry.boundingBox
    close(min.x, 0); close(max.x, length); close(min.y, 0); close(max.y, 3)
    close(min.z, -0.1); close(max.z, 0.1)
    function solid(x,y) {
      const origin = mesh.localToWorld(new THREE.Vector3(x,y,1))
      const direction = new THREE.Vector3(0,0,-1).transformDirection(mesh.matrixWorld)
      return new THREE.Raycaster(origin,direction).intersectObject(mesh,false).length > 0
    }
    for (const op of openings) {
      const x = length * op.positionRatio
      const y = op.sillHeightMeters + op.heightMeters / 2
      for (const side of [-1,1]) {
        assert.equal(solid(x + side*0.49,y), false)
        assert.equal(solid(x + side*0.51,y), true)
      }
      assert.equal(solid(x, op.sillHeightMeters + op.heightMeters + 0.02), true)
      assert.equal(solid(x, op.sillHeightMeters + 0.02), false)
      if (op.sillHeightMeters) assert.equal(solid(x, op.sillHeightMeters - 0.02), true)
    }
    const furniture = furnitureGroups[0]
    close(furniture.position.x, 4*m - bounds.centerX)
    close(furniture.position.z, 7*m - bounds.centerZ)
    close(furniture.rotation.y, -table.rotationRadians)
    // Measure physical furniture in its local frame, excluding the decorative shadow.
    const box = new THREE.Box3()
    for (const child of furniture.children.filter(c => c.material !== furn.shadowDisc)) {
      child.geometry.computeBoundingBox()
      box.union(child.geometry.boundingBox.clone().applyMatrix4(child.matrix))
    }
    const size = box.getSize(new THREE.Vector3())
    close(size.x, table.widthMeters); close(size.y, table.heightMeters); close(size.z, table.depthMeters)
    group.traverse(child => {
      if (child.geometry) {
        for (const attr of Object.values(child.geometry.attributes)) assert.ok(attr.array.every(Number.isFinite))
      }
    })
  } finally {
    disposeGroupGeometries(group)
    disposeArchitecturalMaterials(arch)
    disposeFurnitureMaterials(furn)
  }
})
test('recalibration guards before rebuild', () => {
  assert.equal(validateRecalibrationOpenings([wall], openings, { metersPerUnit: 0.75 }).valid, true)
  assert.equal(validateRecalibrationOpenings([wall], openings, { metersPerUnit: 0.02 }).valid, false)
})
