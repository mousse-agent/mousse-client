import { botEyesOf, botKindOf, type BotEyes, type KnownBotLook } from '../look'
import type { BotFaceState } from './BotFace'
import type { BakedFaceView } from './bakedFaces'
import { faceUniforms, stillPose, type FacePose } from './facePoses'

/**
 * Projection geometry for `MovingBotFace`: maps the baked face layers (eyes, and the mouse's nose and
 * whiskers) onto the shader's head ellipsoid or glass cylinder so they turn together instead of sliding flat.
 * Mirrors desktop `hybridEyes.ts`, matched to this app's `miceShader.ts`.
 */

export interface EyePlace {
  /** Eye centre in CSS pixels from the face's top-left corner. */
  x: number
  y: number
  /** Head roll at the eye, in radians (clockwise on screen). */
  angle: number
  /** CSS pixels per eye unit, across and down. */
  sx: number
  sy: number
}

export interface MovingFaceGeometry {
  /** CSS pixels per world unit at the body, for hops. */
  unit: number
  /** CSS pixels from the left edge to the split between left and right halves (the nose on a mouse, midpoint on a Mousse). */
  seam: number
  /** Baked eye centres in CSS pixels, used as transform-origin for turning and blinking. */
  eyes: [EyePlace, EyePlace]
  /** Transform for eye half `index` (0 left, 1 right) from its baked centre when looking `(lx, ly)`. */
  eye(index: 0 | 1, lx: number, ly: number): string
  /**
   * Transforms (with `transform-origin: 0 0`) for the left and right halves of the mouse's nose and whiskers
   * when looking `(lx, ly)`. Returns `['none', 'none']` on the Mousse or with glasses on (whose frames stay put).
   */
  features(lx: number, ly: number): [string, string]
}

type V3 = [number, number, number]

const HR: V3 = [1.05, 0.92, 0.88]
const HEAD_Y = 0.55
const MS = 0.7
const GLASS_R = 1.465
const EYE_Y = 2.2
const MOUSSE_EYE = 1.35
const MOUSE_EYE_X = 0.37
const MOUSSE_EYE_A = 0.255
const NOSE: V3 = [0, 0.39, 0.855]

const EYE_RADIUS: Record<BotEyes, number> = { pill: 0.225, round: 0.2, dot: 0.105, tall: 0.3, square: 0.223, heart: 0.21, star: 0.285, code: 0.223 }
const EYE_HALF_HEIGHT: Record<BotEyes, number> = { pill: 0.225, round: 0.2, dot: 0.105, tall: 0.3, square: 0.175, heart: 0.3, star: 0.3, code: 0.2 }

/** How far the live face's head turns per unit of look in each state (`FaceMotion.targets`). */
const HEAD_TURN: Partial<Record<BotFaceState, number>> = { idle: 0.5, working: 0.08, stuck: 0.2 }

/** Max radians the mouse's nose and whiskers turn round the head, keeping the whisker tips on the front. */
const FEATURES_TURN = 0.33
const FEATURES_TILT = 0.22

const LENS_ROOM = { mouse: 0.215, mousse: 0.17 } as const

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value))

function rot(a: number, x: number, y: number): [number, number] {
  const c = Math.cos(a)
  const s = Math.sin(a)
  return [c * x - s * y, s * x + c * y]
}

function headDepth(x: number, y: number): number {
  return HR[2] * Math.sqrt(Math.max(0, 1 - (x * x) / (HR[0] * HR[0]) - ((y - HEAD_Y) * (y - HEAD_Y)) / (HR[1] * HR[1])))
}

function bowl(y: number): number {
  if (y < 2.85) return 1.52 * Math.pow(Math.max(0, 1 - Math.pow(Math.max(0, (2.85 - y) / 1.49), 2.6)), 0.385)
  const v = Math.sin(Math.min(1, Math.max(0, (y - 2.85) / 1.26)) * 1.5708)
  return 1.52 - 0.16 * v * v
}

function bodyToWorld(b: V3, pose: FacePose): V3 {
  const [x, y] = rot(pose.roll, b[0], b[1] + 1.47)
  const root = Math.sqrt(pose.sq)
  return [x / root, y * pose.sq - 1.47 + pose.hop, b[2] / root]
}

function mouseHeadToWorld(q: V3, pose: FacePose): V3 {
  let [x, y, z] = [q[0], q[1] + 0.05, q[2]]
  ;[x, y] = rot(pose.hroll, x, y)
  ;[y, z] = rot(pose.pitch, y, z)
  ;[x, z] = rot(-pose.yaw, x, z)
  return bodyToWorld([x, y - 0.05, z], pose)
}

function mousseHeadToWorld(q: V3, pose: FacePose): V3 {
  let [x, y, z] = [q[0], q[1] - 2.6, q[2]]
  ;[y, z] = rot(pose.pitch * 0.5, y, z)
  ;[x, z] = rot(-pose.yaw, x, z)
  return bodyToWorld([x * MS, (y + 2.6) * MS - 1.48, z * MS], pose)
}

function roundHead(p: V3, yaw: number, tilt: number): V3 {
  const s: V3 = [p[0] / HR[0], (p[1] - HEAD_Y) / HR[1], p[2] / HR[2]]
  const r = Math.hypot(s[0], s[1], s[2])
  const across = Math.atan2(s[0], s[2]) + yaw
  const up = Math.asin(clamp(s[1] / r, -1, 1)) + tilt
  return [HR[0] * r * Math.sin(across) * Math.cos(up), HEAD_Y + HR[1] * r * Math.sin(up), HR[2] * r * Math.cos(across) * Math.cos(up)]
}

export function movingFaceGeometry(look: KnownBotLook, state: BotFaceState, view: BakedFaceView, size: number): MovingFaceGeometry {
  const pose = stillPose(state)
  const uniforms = faceUniforms(look, pose, { view, size, samples: 1 })
  const mousse = botKindOf(look) === 'mousse'
  const glasses = look.accessory === 'glasses'
  const shape = botEyesOf(look)
  const close = uniforms.uV[0] > 0.5
  const target = mousse && close ? 0.6 : uniforms.uV[0]
  const th = (uniforms.uV[1] / 9) * (mousse && close ? 1.16 : 1)
  const length = Math.hypot(0.9, 9)
  const fw: V3 = [0, -0.9 / length, -9 / length]
  const up: V3 = [0, -fw[2], fw[1]]
  const project = (p: V3): [number, number] => {
    const v: V3 = [p[0], p[1] - (target + 0.9), p[2] - 9]
    const depth = v[1] * fw[1] + v[2] * fw[2]
    const ux = v[0] / (depth * th)
    const uy = (v[1] * up[1] + v[2] * up[2]) / (depth * th)
    return [(ux * 0.5 + 0.5) * size, (0.5 - uy * 0.5) * size]
  }
  const toWorld = mousse ? mousseHeadToWorld : mouseHeadToWorld
  const es = pose.es
  const unitScale = mousse ? MOUSSE_EYE : 1
  const radius = (EYE_RADIUS[shape] * es) / unitScale
  const halfHeight = (EYE_HALF_HEIGHT[shape] * es) / unitScale
  const turn = (mousse ? 0.22 : 0.0916) + (HEAD_TURN[state] ?? 0) * (mousse ? 1 : 0.5)

  /** Baked eye frame: uses the shader's flat eye offset from `stillPose(state)`. */
  const bakedFrame = (side: -1 | 1): [V3, V3, V3] => {
    if (mousse) {
      const a = side * MOUSSE_EYE_A + pose.lookX * 0.22
      const y = EYE_Y + pose.lookY * 1.2
      return [[Math.sin(a) * GLASS_R, y, Math.cos(a) * GLASS_R], [Math.cos(a) * MOUSSE_EYE, 0, -Math.sin(a) * MOUSSE_EYE], [0, MOUSSE_EYE, 0]]
    }
    const x = side * MOUSE_EYE_X + pose.lookX * 0.09
    const y = HEAD_Y + pose.lookY
    return [[x, y, headDepth(x, y) - 0.035], [1, 0, 0], [0, 1, 0]]
  }

  /** Target eye frame when looking `(lx, ly)`: curves round the head or glass, or stays inside lenses with glasses. */
  const lookFrame = (side: -1 | 1, lx: number, ly: number): [V3, V3, V3] => {
    if (glasses) {
      let [ox, oy] = mousse ? [lx * 0.2387, ly * 0.8889] : [lx * 0.09, ly]
      const reach = Math.hypot(ox, oy)
      const room = Math.max(0, LENS_ROOM[mousse ? 'mousse' : 'mouse'] - EYE_RADIUS[shape] * es * 0.55)
      if (reach > room && reach > 0) [ox, oy] = [(ox * room) / reach, (oy * room) / reach]
      if (mousse) {
        const a = side * MOUSSE_EYE_A + ox * (MOUSSE_EYE / GLASS_R)
        return [[Math.sin(a) * GLASS_R, EYE_Y + oy * MOUSSE_EYE, Math.cos(a) * GLASS_R], [Math.cos(a) * MOUSSE_EYE, 0, -Math.sin(a) * MOUSSE_EYE], [0, MOUSSE_EYE, 0]]
      }
      const x = side * MOUSE_EYE_X + ox
      const y = HEAD_Y + oy
      return [[x, y, headDepth(x, y) - 0.035], [1, 0, 0], [0, 1, 0]]
    }
    if (mousse) {
      const y = clamp(EYE_Y + ly * 1.2, Math.min(EYE_Y, 1.85 + halfHeight), Math.max(EYE_Y, 3.4 - halfHeight))
      const half = Math.asin(Math.min(1, radius / GLASS_R))
      const edge = Math.min(1.2 - half, Math.asin(clamp((0.94 * bowl(y - halfHeight) - radius) / GLASS_R, 0, 1)))
      const limit = Math.max(0, edge - MOUSSE_EYE_A)
      const a = side * MOUSSE_EYE_A + clamp(lx * turn, -limit, limit)
      return [[Math.sin(a) * GLASS_R, y, Math.cos(a) * GLASS_R], [Math.cos(a) * MOUSSE_EYE, 0, -Math.sin(a) * MOUSSE_EYE], [0, MOUSSE_EYE, 0]]
    }
    const u = MOUSE_EYE_X / HR[0]
    const rest = Math.atan2(u, Math.sqrt(1 - u * u))
    const limit = Math.max(0, 1.2 - radius / HR[0] - rest)
    const yaw = clamp(lx * turn, -limit, limit)
    const t = side * rest + yaw
    const tilt = clamp(ly / HR[1], -0.6 + halfHeight / HR[1], 0.75 - halfHeight / HR[1])
    const centre: V3 = [HR[0] * Math.sin(t) * Math.cos(tilt), HEAD_Y + HR[1] * Math.sin(tilt), HR[2] * Math.cos(t) * Math.cos(tilt) - 0.035]
    return [centre, [Math.cos(yaw), 0, -Math.sin(yaw)], [-Math.sin(tilt) * Math.sin(yaw), Math.cos(tilt), -Math.sin(tilt) * Math.cos(yaw)]]
  }

  const placeFrom = ([centre, across, upward]: [V3, V3, V3]): EyePlace => {
    const step = 0.1
    const at = (axis: V3): [number, number] =>
      project(toWorld([centre[0] + axis[0] * step, centre[1] + axis[1] * step, centre[2] + axis[2] * step], pose))
    const [x, y] = project(toWorld(centre, pose))
    const [ax, ay] = at(across)
    const [bx, by] = at(upward)
    return { x, y, angle: Math.atan2(ay - y, ax - x), sx: Math.hypot(ax - x, ay - y) / step, sy: Math.hypot(bx - x, by - y) / step }
  }

  const eyes: [EyePlace, EyePlace] = [placeFrom(bakedFrame(-1)), placeFrom(bakedFrame(1))]
  const [x0] = project(bodyToWorld([0, -0.66, 0], pose))
  const [x1] = project(bodyToWorld([1, -0.66, 0], pose))
  const seam = mousse ? (eyes[0].x + eyes[1].x) / 2 : project(toWorld(NOSE, pose))[0]

  return {
    unit: Math.abs(x1 - x0),
    seam,
    eyes,
    eye(index, lx, ly) {
      if (lx === 0 && ly === 0 && pose.lookX === 0 && pose.lookY === 0) return 'none'
      const from = eyes[index]
      const to = placeFrom(lookFrame(index === 0 ? -1 : 1, lx, ly))
      const dx = to.x - from.x
      const dy = to.y - from.y
      const sx = to.sx / from.sx
      const sy = to.sy / from.sy
      if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01 && Math.abs(sx - 1) < 0.002 && Math.abs(sy - 1) < 0.002 && Math.abs(to.angle - from.angle) < 0.001) {
        return 'none'
      }
      const n = (value: number, digits = 2): string => value.toFixed(digits)
      return `translate(${n(dx)}px, ${n(dy)}px) rotate(${n(to.angle, 4)}rad) scale(${n(sx, 3)}, ${n(sy, 3)}) rotate(${n(-from.angle, 4)}rad)`
    },
    features(lx, ly) {
      if (mousse || glasses || (lx === 0 && ly === 0)) return ['none', 'none']
      const yaw = clamp(lx * turn, -FEATURES_TURN, FEATURES_TURN)
      const tilt = clamp(ly / HR[1], -FEATURES_TILT, FEATURES_TILT)
      const head = (x: number, y: number): V3 => [x, y, headDepth(x, y)]
      // The nose, a point above it, and each side's middle whisker tip.
      const points: V3[] = [NOSE, head(0, 0.5), head(-0.9, 0.35), head(0.9, 0.35)]
      const from = points.map((p) => project(toWorld(p, pose)))
      const to = points.map((p) => project(toWorld(roundHead(p, yaw, tilt), pose)))
      const half = (tip: number): string => {
        const [[x1, y1], [x2, y2], [x3, y3]] = [from[0]!, from[1]!, from[tip]!]
        const det = x1 * (y2 - y3) + x2 * (y3 - y1) + x3 * (y1 - y2)
        if (Math.abs(det) < 1e-6) return 'none'
        const solve = (axis: 0 | 1): [number, number, number] => {
          const [v1, v2, v3] = [to[0]![axis], to[1]![axis], to[tip]![axis]]
          return [
            (v1 * (y2 - y3) + v2 * (y3 - y1) + v3 * (y1 - y2)) / det,
            (x1 * (v2 - v3) + x2 * (v3 - v1) + x3 * (v1 - v2)) / det,
            (x1 * (y2 * v3 - y3 * v2) + x2 * (y3 * v1 - y1 * v3) + x3 * (y1 * v2 - y2 * v1)) / det
          ]
        }
        const [a, c, e] = solve(0)
        const [b, d, f] = solve(1)
        const n = (value: number): string => value.toFixed(4)
        return `matrix(${n(a)}, ${n(b)}, ${n(c)}, ${n(d)}, ${e.toFixed(2)}, ${f.toFixed(2)})`
      }
      return [half(2), half(3)]
    }
  }
}
