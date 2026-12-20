/**
 * Baked indirect light for the room: one irradiance volume (`LightProbeGrid`, a Three.js
 * lighting addon that the SDK does not re-export) re-baked from a low-cost stand-in of the room
 * whenever a light-shaping control settles.
 *
 * Why a stand-in: the bake renders the room from every probe, so it must see only what bounces
 * light — architecture, furniture, bedding, the door leaf at its current angle — never the bulb
 * (it already is the real-time spot), the sky background (already the real-time daylight), the
 * lamp glare, a holographic body or a panel. One merged mesh with per-vertex albedo keeps the
 * bake at a handful of draw calls; the stand-in carries its own copies of the real-time lights, so
 * the result is bounce only and adds to the direct light without doubling it.
 *
 * The addon is imported from `three/addons`: the app's `three` alias is the very module the SDK
 * uses, so there is one Three.js instance. Nothing here touches the simulation: timings aside the
 * bake only writes the probe texture the renderer samples.
 */
import {
  BufferGeometry,
  Color,
  DirectionalLight,
  Float32BufferAttribute,
  Group,
  Matrix3,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  Scene,
  SpotLight,
  SRGBColorSpace,
  Vector3,
} from '@iwsdk/core';
import type { InstancedMesh, Light, Material, OrthographicCamera, Texture, WebGLRenderer } from '@iwsdk/core';
import { LightProbeGrid } from 'three/addons/lighting/LightProbeGrid.js';
import type { Vec3 } from '../../simulation/types.js';
import { INDIRECT } from './lighting.js';

/** A real-time light as the stand-in should carry it. Positions are scene metres local to the room root. */
export interface IndirectSource {
  kind: 'spot' | 'directional';
  color: number;
  intensity: number;
  position: Vec3;
  target: Vec3;
  angle?: number;
  penumbra?: number;
  decay?: number;
  distance?: number;
}

/** Parts smaller than this (metres) bounce too little to be worth a vertex: wires, rings, keys. */
const MIN_PART_RADIUS = 0.07;
/** Emissive surfaces above this are light sources, not bouncers. */
const MAX_EMISSIVE = 0.02;

function meanTexel(texture: Texture): Color {
  const image = texture.image as CanvasImageSource | undefined;
  if (!image || typeof document === 'undefined') return new Color(1, 1, 1);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 8;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return new Color(1, 1, 1);
  try {
    context.drawImage(image, 0, 0, 8, 8);
    const data = context.getImageData(0, 0, 8, 8).data;
    let red = 0, green = 0, blue = 0;
    for (let i = 0; i < data.length; i += 4) { red += data[i]; green += data[i + 1]; blue += data[i + 2]; }
    const count = data.length / 4;
    return new Color().setRGB(red / count / 255, green / count / 255, blue / count / 255, SRGBColorSpace);
  } catch {
    return new Color(1, 1, 1);
  }
}

export class RoomIndirect {
  readonly grid: LightProbeGrid;
  readonly probeCount: number;
  private readonly mount: Group;
  private readonly scene = new Scene();
  private readonly material = new MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0 });
  private readonly staticMesh: Mesh;
  private readonly doorPivot: Group;
  private readonly geometries = new Set<BufferGeometry>();
  private readonly albedos = new Map<string, Color>();
  private extraMesh: Mesh | null = null;
  private lights: Light[] = [];
  enabled = true;
  private baked = false;
  /** Set while the lamp fades: the volume still holds the room the lamp has left, so nothing samples it until the next bake. */
  private hidden = false;
  private disposed = false;
  /**
   * True once a bake has filled the volume: the room is lit by the baked bounce rather than by the
   * analytic fill, except while the volume is hidden for a fading lamp.
   */
  get active(): boolean { return this.enabled && this.baked; }

  constructor(options: {
    /** The room root: the grid is mounted under it, and stand-in geometry is expressed in its local space. */
    mount: Group;
    /** Subtrees the stand-in must not copy (they move, glow or are replaced by a proxy). */
    skip: readonly Object3D[];
    /** The hinged leaf: copied on its own pivot so the bake can swing it. */
    door: Group;
    /** Volume centre in scene metres local to the mount. */
    center: Vec3;
  }) {
    this.mount = options.mount;
    this.probeCount = INDIRECT.resolution.x * INDIRECT.resolution.y * INDIRECT.resolution.z;
    this.grid = new LightProbeGrid(INDIRECT.size.x, INDIRECT.size.y, INDIRECT.size.z, INDIRECT.resolution.x, INDIRECT.resolution.y, INDIRECT.resolution.z);
    this.grid.name = 'room-indirect-probes';
    this.grid.position.set(options.center.x, options.center.y, options.center.z);
    this.staticMesh = new Mesh(this.merge([options.mount], options.skip, options.mount), this.material);
    this.staticMesh.name = 'room-indirect-stand-in';
    this.doorPivot = new Group();
    this.doorPivot.name = 'room-indirect-door';
    this.doorPivot.position.copy(options.door.position);
    this.doorPivot.add(new Mesh(this.merge([options.door], [], options.door), this.material));
    for (const mesh of [this.staticMesh, this.doorPivot.children[0] as Mesh]) {
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.scene.add(mesh);
    }
  }

  /**
   * Re-bakes the volume and returns the seconds it took. Synchronous: it renders once per probe
   * face per bounce pass from the stand-in, then mounts the grid back under the room root.
   */
  bake(renderer: WebGLRenderer, sources: readonly IndirectSource[], doorAngle: number, extras: readonly Object3D[] = []): number {
    if (this.disposed) return 0;
    this.doorPivot.rotation.y = doorAngle;
    if (this.extraMesh) {
      this.scene.remove(this.extraMesh);
      this.geometries.delete(this.extraMesh.geometry);
      this.extraMesh.geometry.dispose();
      this.extraMesh = null;
    }
    if (extras.length > 0) {
      this.extraMesh = new Mesh(this.merge(extras, [], this.mount), this.material);
      this.extraMesh.name = 'room-indirect-soft-goods';
      this.extraMesh.castShadow = true;
      this.extraMesh.receiveShadow = true;
      this.geometries.add(this.extraMesh.geometry);
      this.scene.add(this.extraMesh);
    }
    for (const light of this.lights) {
      this.scene.remove(light, (light as SpotLight | DirectionalLight).target);
      light.dispose();
    }
    this.lights = sources.map((source) => {
      const light = source.kind === 'spot'
        ? new SpotLight(source.color, source.intensity, source.distance ?? 0, source.angle ?? Math.PI / 4, source.penumbra ?? 0, source.decay ?? 2)
        : new DirectionalLight(source.color, source.intensity);
      light.position.set(source.position.x, source.position.y, source.position.z);
      light.target.position.set(source.target.x, source.target.y, source.target.z);
      light.castShadow = true;
      light.shadow.mapSize.set(256, 256);
      light.shadow.bias = -0.0004;
      light.shadow.normalBias = 0.02;
      const camera = light.shadow.camera;
      camera.near = 0.05;
      camera.far = 14;
      if (source.kind === 'directional') {
        const ortho = camera as OrthographicCamera;
        // The real-time daylight's own box across the light's axes: the whole room, so that in
        // the bake too nothing the steep sky could light stands outside it unshadowed.
        ortho.left = -1.7; ortho.right = 1.7; ortho.top = 3.5; ortho.bottom = -1.2;
      }
      camera.updateProjectionMatrix();
      this.scene.add(light, light.target);
      return light;
    });
    this.scene.add(this.grid);
    const started = performance.now();
    this.grid.bake(renderer, this.scene, { cubemapSize: INDIRECT.cubemapSize, bounces: INDIRECT.bounces });
    const seconds = (performance.now() - started) / 1000;
    this.scene.remove(this.grid);
    this.baked = true;
    this.hidden = false;
    if (this.enabled) this.mount.add(this.grid);
    return seconds;
  }

  /** A disabled grid is out of the scene: nothing is baked into it and no shader samples it. */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled || this.hidden) this.grid.removeFromParent();
    else if (this.baked) this.mount.add(this.grid);
  }

  /** Takes the volume out until the next bake, which puts it back: the room it holds is no longer the room. */
  hide(): void {
    this.hidden = true;
    this.grid.removeFromParent();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.grid.removeFromParent();
    this.grid.dispose();
    for (const light of this.lights) light.dispose();
    for (const geometry of this.geometries) geometry.dispose();
    this.material.dispose();
    this.scene.clear();
  }

  /** Mean linear albedo of a material: its colour times the mean texel of its colour map, when it bounces at all. */
  private albedo(material: Material | Material[]): Color | null {
    if (Array.isArray(material)) return null;
    const standard = material as MeshStandardMaterial;
    if (!standard.isMeshStandardMaterial || standard.transparent || !standard.visible) return null;
    const emissive = standard.emissive;
    if (!emissive || standard.emissiveIntensity * Math.max(emissive.r, emissive.g, emissive.b) > MAX_EMISSIVE) return null;
    const color = new Color().copy(standard.color);
    const map = standard.map;
    if (!map) return color;
    let mean = this.albedos.get(map.uuid);
    if (!mean) {
      mean = meanTexel(map);
      this.albedos.set(map.uuid, mean);
    }
    return color.multiply(mean);
  }

  /**
   * One geometry in the mount's local space: position, normal and albedo of every opaque part
   * under the given roots. Reading only; the sources keep their own geometry.
   */
  private merge(roots: readonly Object3D[], skip: readonly Object3D[], mount: Object3D): BufferGeometry {
    mount.updateWorldMatrix(true, true);
    const toMount = new Matrix4().copy(mount.matrixWorld).invert();
    const matrix = new Matrix4(), normalMatrix = new Matrix3(), point = new Vector3(), direction = new Vector3();
    const positions: number[] = [], normals: number[] = [], colors: number[] = [], indices: number[] = [];
    let vertex = 0;
    const visit = (node: Object3D): void => {
      if (node.visible && !skip.includes(node)) {
        const mesh = node as Mesh;
        const geometry = mesh.geometry as BufferGeometry | undefined;
        const color = mesh.isMesh && !(mesh as InstancedMesh).isInstancedMesh && geometry ? this.albedo(mesh.material) : null;
        if (geometry && color) {
          matrix.multiplyMatrices(toMount, mesh.matrixWorld);
          geometry.boundingSphere ?? geometry.computeBoundingSphere();
          const e = matrix.elements;
          const scale = Math.max(Math.hypot(e[0], e[1], e[2]), Math.hypot(e[4], e[5], e[6]), Math.hypot(e[8], e[9], e[10]));
          if ((geometry.boundingSphere?.radius ?? 0) * scale >= MIN_PART_RADIUS) {
            normalMatrix.getNormalMatrix(matrix);
            const position = geometry.getAttribute('position');
            const normal = geometry.getAttribute('normal') ?? (geometry.computeVertexNormals(), geometry.getAttribute('normal'));
            for (let i = 0; i < position.count; i++) {
              point.fromBufferAttribute(position, i).applyMatrix4(matrix);
              direction.fromBufferAttribute(normal, i).applyMatrix3(normalMatrix).normalize();
              positions.push(point.x, point.y, point.z);
              normals.push(direction.x, direction.y, direction.z);
              colors.push(color.r, color.g, color.b);
            }
            if (geometry.index) for (let i = 0; i < geometry.index.count; i++) indices.push(vertex + geometry.index.getX(i));
            else for (let i = 0; i < position.count; i++) indices.push(vertex + i);
            vertex += position.count;
          }
        }
      }
      for (const child of node.children) visit(child);
    };
    for (const root of roots) {
      root.updateWorldMatrix(true, true);
      visit(root);
    }
    const merged = new BufferGeometry();
    merged.setAttribute('position', new Float32BufferAttribute(positions, 3));
    merged.setAttribute('normal', new Float32BufferAttribute(normals, 3));
    merged.setAttribute('color', new Float32BufferAttribute(colors, 3));
    merged.setIndex(indices);
    this.geometries.add(merged);
    return merged;
  }
}
