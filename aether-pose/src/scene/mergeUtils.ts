import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

interface MergeBucket {
  material: THREE.Material;
  geos: THREE.BufferGeometry[];
  castShadow: boolean;
  receiveShadow: boolean;
  renderOrder: number;
}

/**
 * Normalizes and merges static THREE.Mesh geometries grouped by material so
 * complex multi-part props, trees, lanterns, and arenas render in a handful of draw calls.
 */
export function mergeMeshesByMaterial(
  meshes: THREE.Mesh[],
  disposeOriginals = true,
): { group: THREE.Group; geometries: THREE.BufferGeometry[] } {
  const buckets = new Map<string, MergeBucket>();

  for (let i = 0; i < meshes.length; i++) {
    const mesh = meshes[i];
    const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    if (!mat) continue;

    mesh.updateMatrixWorld(true);

    let geo = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
    geo.applyMatrix4(mesh.matrixWorld);

    // Ensure uniform attributes across primitives before merging
    if (!geo.attributes.normal) {
      geo.computeVertexNormals();
    }
    const usesMap = Boolean(
      (mat as THREE.MeshStandardMaterial).map || (mat as THREE.MeshStandardMaterial).bumpMap,
    );
    if (!usesMap && geo.attributes.uv) {
      geo.deleteAttribute('uv');
    } else if (usesMap && !geo.attributes.uv) {
      const count = geo.attributes.position.count;
      geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
    }
    if (geo.attributes.tangent) geo.deleteAttribute('tangent');
    if (geo.attributes.color) geo.deleteAttribute('color');

    const key = mat.uuid;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        material: mat,
        geos: [],
        castShadow: false,
        receiveShadow: false,
        renderOrder: mesh.renderOrder,
      };
      buckets.set(key, bucket);
    }
    bucket.geos.push(geo);
    if (mesh.castShadow) bucket.castShadow = true;
    if (mesh.receiveShadow) bucket.receiveShadow = true;

    if (disposeOriginals) {
      mesh.geometry.dispose();
    }
  }

  const group = new THREE.Group();
  const createdGeos: THREE.BufferGeometry[] = [];

  buckets.forEach((bucket) => {
    const merged = mergeGeometries(bucket.geos, false);
    for (let i = 0; i < bucket.geos.length; i++) {
      bucket.geos[i].dispose();
    }
    if (!merged) return;

    merged.computeBoundingSphere();
    createdGeos.push(merged);

    const mesh = new THREE.Mesh(merged, bucket.material);
    mesh.castShadow = bucket.castShadow;
    mesh.receiveShadow = bucket.receiveShadow;
    mesh.renderOrder = bucket.renderOrder;
    mesh.updateMatrix();
    mesh.matrixAutoUpdate = false;
    group.add(mesh);
  });

  group.updateMatrix();
  group.matrixAutoUpdate = false;
  return { group, geometries: createdGeos };
}
