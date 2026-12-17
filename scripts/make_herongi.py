# 헤롱이(강아지 인형) 모델·뼈대·동작을 만들어 GLB로 내보낸다. 설계 docs/design.md 3·9~14절.
# 사용: blender -b --factory-startup --python-exit-code 1 -P scripts/make_herongi.py -- <출력 폴더> [미리보기 폴더|-] [단계: model|all]
# 좌표: 미터, 앞 -Y, 위 +Z, 강아지의 왼쪽 +X(오른쪽 -X). 기본 자세는 네 발로 선 자세.
import json
import math
import os
import sys

import bmesh
import bpy
import numpy as np
from mathutils import Euler, Matrix, Vector

TAU = math.tau
FPS = 24
SIT_HEIGHT = 0.55  # 사용자 답: 앉은 키 약 55cm
RUN_CROUCH, WALK_CROUCH = 0.045, 0.01  # 달리기·걷기 때 몸을 낮춰 다리가 발 목표에 닿게(실제 크기 전 단위)
TAIL_R = 0.034  # 앉을 때 꼬리 뼈 끝을 둘 높이(꼬리 굵기 + 여유, 실제 크기 전 단위)
FLY_LIFT = 0.3  # 날기 클립에서 띄워 두는 높이(앉은 키 대비)

FUR = (0.76, 0.58, 0.4)  # 사진의 황금빛 베이지(실내 조명 평균 R150 G130 B120)를 웹 화면(ACES)에서 덜 바래 보이게 조금 진하고 따뜻하게(sRGB)
PALETTE = {  # 부품 팔레트(sRGB). 칸 순서가 UV 위치
    'black': (0.09, 0.08, 0.08),
    'mouth': (0.16, 0.10, 0.10),
    'tongue': (0.78, 0.33, 0.30),
    'bow': (0.96, 0.74, 0.82),
    'eye': (0.05, 0.04, 0.04),
}


def smooth(x):
    x = max(0.0, min(1.0, x))
    return x * x * (3 - 2 * x)


def mix(a, b, t):
    return a + (b - a) * t


def link(ob):
    bpy.context.scene.collection.objects.link(ob)
    return ob


def ellipsoid(name, c, r, rot=(0, 0, 0), seg=40):
    """중심 c, 반지름 r(x, y, z), 회전 rot(도, XYZ)의 타원체 메시"""
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=seg, v_segments=seg // 2, radius=1.0)
    m = Matrix.Translation(Vector(c)) @ Euler([math.radians(a) for a in rot]).to_matrix().to_4x4() @ Matrix.Diagonal((*r, 1))
    bmesh.ops.transform(bm, matrix=m, verts=bm.verts)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    return link(bpy.data.objects.new(name, me))


def segment(name, a, b, ra, rb, n=5):
    """a에서 b까지 굵기가 ra에서 rb로 변하는 소시지(타원체를 겹쳐서)"""
    a, b = Vector(a), Vector(b)
    d = b - a
    rot = d.to_track_quat('Z', 'Y').to_euler()
    obs = []
    for i in range(n):
        t = (i + 0.5) / n
        r = mix(ra, rb, t)
        q = Euler(rot).to_matrix()
        c = a + d * t
        ob = ellipsoid(f'{name}{i}', c, (r, r, max(r, d.length / n * 0.9)), (0, 0, 0))
        ob.data.transform(Matrix.Translation(c) @ q.to_4x4() @ Matrix.Translation(-c))
        obs.append(ob)
    return obs


def join(obs, name):
    bpy.ops.object.select_all(action='DESELECT')
    for o in obs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = obs[0]
    bpy.ops.object.join()
    ob = bpy.context.view_layer.objects.active
    ob.name = name
    ob.data.name = name
    return ob


def apply_mod(ob, kind, **kw):
    m = ob.modifiers.new(kind.lower(), kind)
    for k, v in kw.items():
        setattr(m, k, v)
    bpy.context.view_layer.objects.active = ob
    bpy.ops.object.modifier_apply(modifier=m.name)


def plush(obs, name, voxel=0.0045, smooth_iter=12, faces=None):
    """겹친 덩어리를 하나의 매끈한 봉제 인형 표면으로: 복셀 리메시로 합치고 다듬은 뒤 줄인다."""
    ob = join(obs, name)
    apply_mod(ob, 'REMESH', mode='VOXEL', voxel_size=voxel, adaptivity=0.0)
    apply_mod(ob, 'SMOOTH', factor=0.8, iterations=smooth_iter)
    if faces:
        apply_mod(ob, 'DECIMATE', ratio=min(1.0, faces / max(1, len(ob.data.polygons))))
    for p in ob.data.polygons:
        p.use_smooth = True
    return ob


# ---------- 모양 (사진 6장 참고) ----------
def build_shapes():
    body = []
    E = lambda n, c, r, rot=(0, 0, 0): body.append(ellipsoid(n, c, r, rot))
    E('torso', (0, 0.0, 0.258), (0.126, 0.215, 0.124))
    E('chest', (0, -0.1, 0.262), (0.112, 0.12, 0.118))
    E('neck', (0, -0.19, 0.335), (0.088, 0.085, 0.105), (25, 0, 0))
    E('head', (0, -0.255, 0.43), (0.118, 0.112, 0.106))
    E('brow', (0, -0.29, 0.455), (0.095, 0.07, 0.07))
    E('muzzle', (0, -0.345, 0.395), (0.066, 0.078, 0.056), (-8, 0, 0))
    for s in (1, -1):
        E('cheek', (0.048 * s, -0.325, 0.392), (0.05, 0.05, 0.046))
        # 앞다리
        E('fleg', (0.07 * s, -0.13, 0.15), (0.046, 0.05, 0.11))
        E('fpaw', (0.07 * s, -0.152, 0.036), (0.048, 0.064, 0.036))
        # 뒷다리
        E('thigh', (0.078 * s, 0.12, 0.2), (0.056, 0.075, 0.085), (-12, 0, 0))
        E('hleg', (0.078 * s, 0.135, 0.1), (0.043, 0.046, 0.075))
        E('hpaw', (0.078 * s, 0.112, 0.036), (0.05, 0.064, 0.036))
    body += segment('tail', (0, 0.2, 0.3), (0, 0.33, 0.25), 0.034, 0.03, 4)
    body += segment('tailb', (0, 0.33, 0.25), (0, 0.41, 0.15), 0.03, 0.024, 4)
    fur = plush(body, 'fur', smooth_iter=30, faces=22000)
    ears = []
    for s in (1, -1):
        ears.append(ellipsoid('ear', (0.124 * s, -0.236, 0.382), (0.027, 0.068, 0.1), (0, -10 * s, 0)))
        ears.append(ellipsoid('earTop', (0.102 * s, -0.236, 0.462), (0.034, 0.058, 0.034)))
    ear = plush(ears, 'ears', voxel=0.004, smooth_iter=8, faces=6000)
    parts = {}
    P = lambda n, kind, c, r, rot=(0, 0, 0): parts.setdefault(kind, []).append(ellipsoid(n, c, r, rot, seg=24))
    P('nose', 'black', (0, -0.418, 0.414), (0.034, 0.025, 0.026), (-10, 0, 0))
    for s in (1, -1):
        P('eye', 'eye', (0.05 * s, -0.343, 0.462), (0.018, 0.005, 0.008), (0, 12 * s, -28 * s))
        for yy in (-0.152, 0.112):
            x = 0.07 if yy < 0 else 0.078
            P('pad', 'black', (x * s, yy, 0.006), (0.04, 0.052, 0.007))
    P('mouth', 'mouth', (0, -0.38, 0.362), (0.042, 0.03, 0.017), (-15, 0, 0))
    P('tongue', 'tongue', (0, -0.398, 0.346), (0.022, 0.03, 0.008), (-35, 0, 0))
    # 분홍 리본: 오른쪽(-X) 귀 위
    bx, by, bz = -0.118, -0.24, 0.49
    P('bowL', 'bow', (bx, by - 0.03, bz + 0.006), (0.011, 0.033, 0.022), (0, -25, 18))
    P('bowR', 'bow', (bx, by + 0.03, bz + 0.006), (0.011, 0.033, 0.022), (0, -25, -18))
    P('knot', 'bow', (bx - 0.004, by, bz + 0.004), (0.013, 0.013, 0.013))
    P('tail1', 'bow', (bx - 0.002, by - 0.014, bz - 0.022), (0.007, 0.009, 0.02), (25, 0, 0))
    P('tail2', 'bow', (bx - 0.002, by + 0.014, bz - 0.022), (0.007, 0.009, 0.02), (-25, 0, 0))
    return fur, ear, parts


# ---------- 재질 ----------
def srgb(c):
    return tuple(x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c)


def fur_images(size=512, seed=7):
    """털 무늬 색과 노멀맵(반복). 짧은 털 가닥을 많이 그려 높이 지도를 만들고 기울기로 노멀을 만든다."""
    rng = np.random.default_rng(seed)
    h = np.zeros((size, size), np.float32)
    col = np.zeros((size, size), np.float32)
    for _ in range(9000):
        x, y = rng.uniform(0, size, 2)
        ang = rng.normal(math.pi / 2, 0.5)
        ln = rng.uniform(6, 16)
        tone = rng.normal(0, 1)
        for k in range(int(ln)):
            px, py = int(x + math.cos(ang) * k) % size, int(y + math.sin(ang) * k) % size
            v = 1 - k / ln * 0.6
            h[py, px] = max(h[py, px], v)
            col[py, px] += tone * 0.4
    # 부드럽게
    for _ in range(2):
        h = (h + np.roll(h, 1, 0) + np.roll(h, -1, 0) + np.roll(h, 1, 1) + np.roll(h, -1, 1)) / 5
        col = (col + np.roll(col, 1, 0) + np.roll(col, -1, 0) + np.roll(col, 1, 1) + np.roll(col, -1, 1)) / 5
    gx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * 2.2
    gy = (np.roll(h, -1, 0) - np.roll(h, 1, 0)) * 2.2
    n = np.stack([-gx, -gy, np.ones_like(h)], -1)
    n /= np.linalg.norm(n, axis=-1, keepdims=True)
    base = np.array(FUR, np.float32)
    shade = np.clip(0.88 + 0.22 * h + 0.06 * np.tanh(col), 0.7, 1.12)
    rgb = np.clip(base[None, None, :] * shade[..., None], 0, 1)
    imgs = {}
    for name, arr, cs in (('fur_color', rgb, 'sRGB'), ('fur_normal', n * 0.5 + 0.5, 'Non-Color')):
        img = bpy.data.images.new(name, size, size, alpha=False)
        img.colorspace_settings.name = cs
        rgba = np.concatenate([arr, np.ones((size, size, 1), np.float32)], -1)
        img.pixels.foreach_set(rgba.ravel())
        img.pack()
        imgs[name] = img
    return imgs


def palette_image():
    keys = list(PALETTE)
    W = 8 * len(keys)
    a = np.zeros((8, W, 4), np.float32)
    for i, k in enumerate(keys):
        a[:, i * 8:(i + 1) * 8, :3] = PALETTE[k]
        a[:, :, 3] = 1
    img = bpy.data.images.new('parts', W, 8, alpha=False)
    img.colorspace_settings.name = 'sRGB'
    img.pixels.foreach_set(a.ravel())
    img.pack()
    return img, {k: ((i + 0.5) / len(keys), 0.5) for i, k in enumerate(keys)}


def material(name, color_img, normal_img=None, rough=1.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    bsdf = nt.nodes['Principled BSDF']
    bsdf.inputs['Roughness'].default_value = rough
    bsdf.inputs['Metallic'].default_value = 0.0
    tex = nt.nodes.new('ShaderNodeTexImage')
    tex.image = color_img
    tex.interpolation = 'Closest' if normal_img is None else 'Linear'
    nt.links.new(tex.outputs['Color'], bsdf.inputs['Base Color'])
    if normal_img is not None:
        nt_ = nt.nodes.new('ShaderNodeTexImage')
        nt_.image = normal_img
        nm = nt.nodes.new('ShaderNodeNormalMap')
        nm.inputs['Strength'].default_value = 0.8
        nt.links.new(nt_.outputs['Color'], nm.inputs['Color'])
        nt.links.new(nm.outputs['Normal'], bsdf.inputs['Normal'])
    return m


def uv_fur(ob, repeat=5.0):
    bpy.ops.object.select_all(action='DESELECT')
    ob.select_set(True)
    bpy.context.view_layer.objects.active = ob
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=math.radians(66), island_margin=0.0)
    bpy.ops.object.mode_set(mode='OBJECT')
    uv = ob.data.uv_layers.active.data
    a = np.empty(len(uv) * 2, np.float32)
    uv.foreach_get('uv', a)
    uv.foreach_set('uv', a * repeat)


def uv_flat(ob, at):
    if not ob.data.uv_layers:
        ob.data.uv_layers.new()
    uv = ob.data.uv_layers.active.data
    uv.foreach_set('uv', np.tile(np.array(at, np.float32), len(uv)))


def build_model():
    fur, ear, parts = build_shapes()
    imgs = fur_images()
    pal, at = palette_image()
    m_fur = material('fur', imgs['fur_color'], imgs['fur_normal'])
    m_parts = material('parts', pal, rough=0.55)
    for ob in (fur, ear):
        uv_fur(ob)
        ob.data.materials.append(m_fur)
    part_obs = []
    for kind, obs in parts.items():
        for ob in obs:
            uv_flat(ob, at[kind])
            ob.data.materials.append(m_parts)
            for p in ob.data.polygons:
                p.use_smooth = True
            ob['kind'] = kind
            part_obs.append(ob)
    return fur, ear, part_obs


# ---------- 미리보기 ----------
def preview_setup(res=(480, 640)):
    sc = bpy.context.scene
    sc.render.engine = 'BLENDER_WORKBENCH'
    sc.display.shading.color_type = 'TEXTURE'
    sc.display.shading.light = 'STUDIO'
    sc.view_settings.view_transform = 'Standard'
    sc.render.resolution_x, sc.render.resolution_y = res
    sc.render.film_transparent = False
    cam = bpy.data.objects.get('cam') or link(bpy.data.objects.new('cam', bpy.data.cameras.new('cam')))
    cam.data.clip_start, cam.data.clip_end = 0.01, 20
    cam.data.lens = 50
    sc.camera = cam
    return sc, cam


def shoot(out, name, d, aim=(0, -0.05, 0.25), dist=1.6):
    sc, cam = preview_setup()
    d = Vector(d).normalized()
    cam.location = Vector(aim) + d * dist
    cam.rotation_euler = (Vector(aim) - cam.location).to_track_quat('-Z', 'Y').to_euler()
    sc.render.filepath = os.path.join(out, f'{name}.png')
    bpy.ops.render.render(write_still=True)


# ---------- 뼈대 ----------
def skeleton():
    """이름 → (머리, 꼬리, 부모, 변형). 다리 끝의 *Ik 뼈는 발 목표(부모 없음, 변형 안 함)."""
    b = {
        'root': ((0, 0, 0), (0, -0.05, 0), None, True),
        'hips': ((0, 0.15, 0.262), (0, 0.03, 0.265), 'root', True),
        'spine': ((0, 0.03, 0.265), (0, -0.08, 0.27), 'hips', True),
        'chest': ((0, -0.08, 0.27), (0, -0.165, 0.29), 'spine', True),
        'neck': ((0, -0.165, 0.29), (0, -0.225, 0.37), 'chest', True),
        'head': ((0, -0.225, 0.37), (0, -0.33, 0.45), 'neck', True),
    }
    tail = [(0, 0.19, 0.3), (0, 0.26, 0.285), (0, 0.33, 0.25), (0, 0.375, 0.2), (0, 0.41, 0.13)]
    parent = 'hips'
    for i, (a, c) in enumerate(zip(tail, tail[1:])):
        b[f'tail{i}'] = (a, c, parent, True)
        parent = f'tail{i}'
    for s, n in ((1, 'L'), (-1, 'R')):
        b[f'ear1.{n}'] = ((0.1 * s, -0.236, 0.47), (0.124 * s, -0.236, 0.4), 'head', True)
        b[f'ear2.{n}'] = ((0.124 * s, -0.236, 0.4), (0.13 * s, -0.236, 0.29), f'ear1.{n}', True)
        for leg, top, pts in (
            ('f', 'chest', [(0.07, -0.13, 0.25), (0.07, -0.118, 0.145), (0.07, -0.135, 0.05), (0.07, -0.19, 0.02)]),
            ('h', 'hips', [(0.078, 0.12, 0.25), (0.078, 0.102, 0.145), (0.078, 0.13, 0.05), (0.078, 0.07, 0.02)]),
        ):
            q = [(x * s, y, z) for x, y, z in pts]
            b[f'{leg}Upper.{n}'] = (q[0], q[1], top, True)
            b[f'{leg}Lower.{n}'] = (q[1], q[2], f'{leg}Upper.{n}', True)
            b[f'{leg}Foot.{n}'] = (q[2], q[3], f'{leg}Lower.{n}', True)
            b[f'{leg}Ik.{n}'] = (q[2], q[3], None, False)
    return b


def make_rig(bones):
    arm = link(bpy.data.objects.new('rig', bpy.data.armatures.new('rig')))
    bpy.ops.object.select_all(action='DESELECT')
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode='EDIT')
    for name, (head, tail, parent, deform) in bones.items():
        e = arm.data.edit_bones.new(name)
        e.head, e.tail, e.use_deform = head, tail, deform
        if parent:
            e.parent = arm.data.edit_bones[parent]
    bpy.ops.object.mode_set(mode='OBJECT')
    return arm


def bind(arm, fur, ear, parts, bones):
    """털(몸+귀)은 자동 무게, 단단한 부품은 붙은 뼈에 100%. 하나의 스킨 메시로 합친다."""
    body = join([fur, ear], 'herongi')
    bpy.ops.object.select_all(action='DESELECT')
    body.select_set(True)
    arm.select_set(True)
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.parent_set(type='ARMATURE_AUTO')
    names = {g.index: g.name for g in body.vertex_groups}
    empty = 0
    for v in body.data.vertices:
        if not any(g.weight > 1e-4 for g in v.groups):
            empty += 1
            near = min((n for n, x in bones.items() if x[3] and n != 'root'), key=lambda n: (Vector(bones[n][0]) - v.co).length)
            g = body.vertex_groups.get(near) or body.vertex_groups.new(name=near)
            g.add([v.index], 1.0, 'REPLACE')
    for ob in parts:
        c = sum((v.co for v in ob.data.vertices), Vector()) / len(ob.data.vertices)
        kind = ob['kind']
        if kind == 'bow':
            bone = 'ear1.R'
        elif ob.name.startswith('pad'):
            side = 'L' if c.x > 0 else 'R'
            bone = f"{'f' if c.y < 0 else 'h'}Foot.{side}"
        else:
            bone = 'head'
        ob.vertex_groups.new(name=bone).add(list(range(len(ob.data.vertices))), 1.0, 'REPLACE')
    mesh = join([body, *parts], 'herongi')
    # 한 정점에 뼈 4개까지(내보내기와 같게), 합이 1
    groups = mesh.vertex_groups
    gname = {g.index: g.name for g in groups}
    for v in mesh.data.vertices:
        ws = sorted(((g.weight, g.group) for g in v.groups if g.weight > 1e-4), reverse=True)
        keep = ws[:4]
        total = sum(w for w, _ in keep)
        for g in list(v.groups):
            groups[g.group].remove([v.index])
        for w, gi in keep:
            groups[gi].add([v.index], w / total, 'REPLACE')
    print('RIG 정점', len(mesh.data.vertices), '무게 없어 가까운 뼈로 채운 정점', empty)
    return mesh


# ---------- 동작 ----------
class Animator:
    def __init__(self, arm, bones, K):
        self.arm, self.bones, self.K = arm, bones, K
        self.pb = arm.pose.bones
        self.rest = {b.name: b.bone.matrix_local.copy() for b in self.pb}
        self.prev = {}
        self.hips_moves = []
        for b in self.pb:
            b.rotation_mode = 'QUATERNION'
        self.legs = [(leg, n) for leg in ('f', 'h') for n in 'LR']
        for leg, n in self.legs:
            ik = self.pb[f'{leg}Lower.{n}'].constraints.new('IK')
            ik.target, ik.subtarget, ik.chain_count, ik.iterations = arm, f'{leg}Ik.{n}', 2, 500
            ik.use_stretch = False
            cr = self.pb[f'{leg}Foot.{n}'].constraints.new('COPY_ROTATION')
            cr.target, cr.subtarget = arm, f'{leg}Ik.{n}'

    def key(self, name, q, f, loc=None):
        if name in self.prev and self.prev[name].dot(q) < 0:
            q = -q
        self.prev[name] = q
        b = self.pb[name]
        b.rotation_quaternion = q
        b.keyframe_insert('rotation_quaternion', frame=f)
        if loc is not None:
            b.location = loc
            b.keyframe_insert('location', frame=f)

    def rot(self, f, name, x=0.0, y=0.0, z=0.0, loc=None):
        """모델 축 기준(도): x+ 고개 숙임(뒤쪽 뼈는 올림), y+ 오른쪽으로 기울기, z+ 왼쪽으로 돌림. loc은 모델 축 이동(미터, 실제 크기)."""
        r = self.rest[name].to_3x3()
        m = Matrix.Rotation(math.radians(z), 3, 'Z') @ Matrix.Rotation(math.radians(y), 3, 'Y') @ Matrix.Rotation(math.radians(x), 3, 'X')
        if loc is not None:
            if name != 'hips' and self.bones[name][3]:
                raise SystemExit(f'이동은 골반(hips)만 쓸 수 있습니다: {name}')
            if name == 'hips':
                self.hips_moves.append(Vector(loc).length)
        self.key(name, (r.inverted() @ m @ r).to_quaternion(), f, None if loc is None else r.inverted() @ Vector(loc))

    def foot(self, f, leg, n, dy, dz, pitch=0.0, dx=0.0):
        """발 목표를 정지 자리에서 (dx, dy, dz)만큼(미터), 앞뒤로 pitch도 기울인다."""
        self.rot(f, f'{leg}Ik.{n}', x=pitch, loc=(dx, dy, dz))

    def new_action(self, name):
        ad = self.arm.animation_data or self.arm.animation_data_create()
        ad.action = bpy.data.actions.new(name)
        self.prev = {}

    def stash(self):
        ad = self.arm.animation_data
        act = ad.action
        act.use_fake_user = True
        t = ad.nla_tracks.new()
        t.name = act.name
        t.strips.new(act.name, 0, act)
        t.mute = True
        ad.action = None

    def tail(self, f, phase, wag, lift=0.0, xs=(0, 0, 0, 0)):
        """x+는 꼬리를 올림. xs는 마디별 기본 각도, lift는 마디마다 나눠서."""
        for j in range(4):
            lag = TAU * phase - j * 0.55
            self.rot(f, f'tail{j}', x=xs[j] + lift / 4, z=wag * (0.7 + 0.2 * j) * math.sin(lag))

    RUN_EARS = (14, 10)  # 뛸 때 귀 앞뒤 출렁(도), 뒤로 젖힘(도). 실사 모델은 rig_herongi.py가 바꾼다.

    def ears(self, f, phase, swing, out=0.0, back=0.0, flap=0.0):
        """귀: swing 앞뒤 출렁, out 옆으로 펼침(도), back 뒤로 젖힘, flap 위아래 퍼덕임"""
        for n, s in (('L', 1), ('R', -1)):
            k = math.sin(TAU * phase)
            k2 = math.sin(TAU * phase - 0.9)
            self.rot(f, f'ear1.{n}', x=-back + swing * k, y=-s * (out + flap * k))
            self.rot(f, f'ear2.{n}', x=-back * 0.4 + swing * 0.8 * k2, y=-s * (0.25 * out + flap * 0.7 * k2))

    # 앉기(사진 3~5): 몸통을 세우고(골반 55도), 앞다리는 곧게 바닥까지, 뒷다리는 접어 발을 앞으로, 꼬리는 바닥에.
    SIT_HIPS = -55

    def sit_pose(self, f, P, breath=0.0, tilt=0.0, look=0.0):
        a, c = self.SIT_HIPS, P['bend']
        up = a + 2 * c  # 가슴까지 고개가 들린 양(음수)
        self.rot(f, 'root')
        self.rot(f, 'hips', x=a + 0.6 * breath, loc=(0, 0, -P['drop']))
        self.rot(f, 'spine', x=c - 0.8 * breath)
        self.rot(f, 'chest', x=c - 0.6 * breath)
        self.rot(f, 'neck', x=-0.7 * up - 3 + 0.8 * breath, z=0.4 * look)
        self.rot(f, 'head', x=-0.3 * up - 3, y=tilt, z=look)
        for n in 'LR':
            self.foot(f, 'f', n, P['fdy'], 0)
            self.foot(f, 'h', n, P['hdy'], 0, pitch=-6)

    def _pose_once(self, P):
        self.new_action('_sit')
        self.sit_pose(0, P)
        self.tail(0, 0, 0, xs=P.get('tail', (0, 0, 0, 0)))
        bpy.context.scene.frame_set(0)

    def _drop_pose(self):
        act = self.arm.animation_data.action
        self.arm.animation_data.action = None
        bpy.data.actions.remove(act)

    def solve_sit(self, mesh, rump):
        """1) 엉덩이 정점(rump, 골반·꼬리 무게)이 바닥(0.4cm)에 닿는 내림 양, 2) 어깨가 앞다리 길이 안에 들어오는 등 굽힘을 찾는다."""
        K = self.K
        P = dict(drop=0.0, bend=0.0, fdy=0.0, hdy=-0.1 * K)
        pb = self.arm.pose.bones
        sh0 = self.rest['fUpper.L'].translation.copy()

        def drop():
            lo, hi = 0.0, 0.3 * K
            for _ in range(16):
                P['drop'] = (lo + hi) / 2
                self._pose_once(P)
                z = verts_of(mesh)[rump][:, 2].min()
                self._drop_pose()
                lo, hi = (P['drop'], hi) if z > 0.004 * K else (lo, P['drop'])
            P['drop'] = (lo + hi) / 2
        drop()
        lo, hi = 0.0, 45.0
        for _ in range(14):
            P['bend'] = (lo + hi) / 2
            self._pose_once(P)
            z = pb['fUpper.L'].head.z
            self._drop_pose()
            lo, hi = (P['bend'], hi) if z > sh0.z - 0.012 * K else (lo, P['bend'])
        P['bend'] = (lo + hi) / 2
        drop()
        self._pose_once(P)
        P['fdy'] = pb['fUpper.L'].head.y - sh0.y - 0.015 * K
        self._drop_pose()
        # 꼬리: 마디 끝이 바닥 위(꼬리 굵기만큼)에 눕도록 마디마다 차례로 각도를 찾는다(사진 1·6)
        xs = [0.0] * 4
        for j in range(4):
            lo, hi = -80.0, 140.0
            for _ in range(14):
                xs[j] = (lo + hi) / 2
                P['tail'] = tuple(xs)
                self._pose_once(P)
                z = pb[f'tail{j}'].tail.z
                self._drop_pose()
                lo, hi = (xs[j], hi) if z < TAIL_R * K else (lo, xs[j])
            xs[j] = (lo + hi) / 2
        P['tail'] = tuple(round(x, 2) for x in xs)
        self.hips_moves = []
        print('SIT', P)
        return P

    def idle(self, P):
        self.new_action('idle')
        T, F = 6, 6 * FPS
        for f in range(F + 1):
            t = f / FPS
            br = math.sin(TAU * t / 3)

            def bump(a, b, c, e):
                return smooth((t - a) / (b - a)) * (1 - smooth((t - c) / (e - c)))
            tilt = 14 * bump(0.8, 1.4, 2.2, 2.8) - 12 * bump(3.6, 4.2, 4.9, 5.5)
            look = 10 * bump(2.6, 3.2, 3.6, 4.2)
            self.sit_pose(f, P, br, tilt, look)
            self.tail(f, t / 1.0, 9, xs=P['tail'])
            self.ears(f, t / 3, 3)
        self.stash()
        return F

    def gait(self, name, stride, period, duty, lift, bob, offs, flex):
        K = self.K
        F = round(period * FPS)
        speed = stride * K / (F / FPS)
        d = stride * duty * K
        self.new_action(name)
        running = name == 'run'
        for f in range(F + 1):
            p = f / F
            s1, s2 = math.sin(TAU * p), math.sin(2 * TAU * p)
            if running:
                # 깡충: 앞발·뒷발 묶음. 몸을 접었다 폈다(flex), 공중에서 위로
                hz = bob * K * max(0.0, math.sin(TAU * (p - 0.15)))
                self.rot(f, 'root')
                self.rot(f, 'hips', x=flex * math.sin(TAU * p), loc=(0, 0, hz - RUN_CROUCH * K))
                self.rot(f, 'spine', x=-flex * 0.5 * math.sin(TAU * p))
                self.rot(f, 'chest', x=-flex * 0.5 * math.sin(TAU * p))
                self.rot(f, 'neck', x=6 * math.sin(TAU * p + 0.6))
                self.rot(f, 'head', x=-6 * math.sin(TAU * p + 0.6))
            else:
                self.rot(f, 'root')
                self.rot(f, 'hips', x=-1.0 * s2, y=2.0 * s1, z=-3 * s1, loc=(0.004 * K * s1, 0, bob * K * math.cos(2 * TAU * p) - WALK_CROUCH * K))
                self.rot(f, 'spine', z=2.0 * s1)
                self.rot(f, 'chest', x=0.6 * s2, z=2.0 * s1)
                self.rot(f, 'neck', x=2.5 * s2, z=-1.5 * s1)
                self.rot(f, 'head', x=-2.0 * s2, z=-1.5 * s1)
            self.tail(f, p * (1 if running else 2), 14 if running else 20, lift=-20 if running else -8)
            self.ears(f, p * (1 if running else 2), self.RUN_EARS[0] if running else 7, back=self.RUN_EARS[1] if running else 0)
            for leg, n in self.legs:
                u = (p - offs[(leg, n)]) % 1.0
                if u < duty:
                    k = u / duty
                    self.foot(f, leg, n, mix(-d / 2, d / 2, k), 0, pitch=10 * smooth((k - 0.6) / 0.4))
                else:
                    k = (u - duty) / (1 - duty)
                    e = k * k * (3 - 2 * k)
                    self.foot(f, leg, n, mix(d / 2, -d / 2, e), lift * K * math.sin(math.pi * k) ** 0.8, pitch=mix(25, 0, k) * math.sin(math.pi * k) + 10 * (1 - k))
        self.stash()
        return F, speed

    def fly(self, lift):
        """상상한 날기: 몸을 쭉 펴고 앞발은 앞으로, 뒷발은 뒤로, 귀를 날개처럼 펼쳐 퍼덕인다."""
        K = self.K
        self.new_action('fly')
        T = 1.0  # 퍼덕임 두 번
        F = round(T * FPS)
        for f in range(F + 1):
            p = f / F
            flap = math.sin(TAU * 2 * p)
            hz = lift + 0.012 * K * math.sin(TAU * 2 * p - 1.2)
            self.rot(f, 'root')
            self.rot(f, 'hips', x=-4 + 1.5 * flap, loc=(0, 0, hz))
            self.rot(f, 'spine', x=1.0 * flap)
            self.rot(f, 'chest', x=-1.5)
            self.rot(f, 'neck', x=-8)
            self.rot(f, 'head', x=-6 + 2 * flap)
            self.tail(f, p * 2, 10, lift=-35)
            self.ears(f, p * 2, 0, out=70, flap=28)
            # 슈퍼맨 자세: 앞발은 앞·위로, 뒷발은 뒤·위로(몸과 함께 떠 있으므로 hz를 더함)
            for n in 'LR':
                self.foot(f, 'f', n, -0.11 * K, hz + 0.1 * K, pitch=-70)
                self.foot(f, 'h', n, 0.12 * K, hz + 0.09 * K, pitch=75)
        self.stash()
        return F


# ---------- 검사·측정 ----------
def verts_of(ob):
    e = ob.evaluated_get(bpy.context.evaluated_depsgraph_get())
    m = e.to_mesh()
    a = np.empty(len(m.vertices) * 3, np.float32)
    m.vertices.foreach_get('co', a)
    e.to_mesh_clear()
    w = np.array(e.matrix_world)
    return a.reshape(-1, 3) @ w[:3, :3].T + w[:3, 3]


def use(arm, name):
    ad = arm.animation_data
    ad.action = bpy.data.actions[name]
    if hasattr(ad, 'action_slot') and ad.action_slot is None and ad.action.slots:
        ad.action_slot = ad.action.slots[0]


def bound(mesh, arm, T):
    """설계 14절: Rmax = max_v max_b (|v_rest − head_b| + chain(b)) + T. chain(b)는 원점→뿌리 머리→…→b 머리까지 정지 자세 머리 사이 거리의 합."""
    bones = arm.data.bones
    chain = {}

    def ch(b):
        if b.name in chain:
            return chain[b.name]
        h = b.head_local
        chain[b.name] = (h.length if b.parent is None else ch(b.parent) + (h - b.parent.head_local).length)
        return chain[b.name]
    gname = {g.index: g.name for g in mesh.vertex_groups}
    best = 0.0
    for v in mesh.data.vertices:
        for g in v.groups:
            if g.weight <= 1e-4:
                continue
            b = bones[gname[g.group]]
            best = max(best, (v.co - b.head_local).length + ch(b))
    return best + T


def check(mesh, arm, info, Rmax):
    sc = bpy.context.scene
    rest = np.array([v.co for v in mesh.data.vertices])
    edges = np.array([e.vertices[:] for e in mesh.data.edges])
    rl = np.linalg.norm(rest[edges[:, 0]] - rest[edges[:, 1]], axis=1) + 1e-6
    feet = {}
    for leg in ('f', 'h'):
        for n in 'LR':
            p = arm.data.bones[f'{leg}Foot.{n}'].head_local
            feet[(leg, n)] = (np.hypot(rest[:, 0] - p.x, rest[:, 1] - p.y) < 0.04) & (rest[:, 2] < 0.012)
    worst = 0.0
    for act, meta in info.items():
        use(arm, act)
        F = meta['frames']
        fr = []
        gap = 0.0
        for f in range(F + 1):
            sc.frame_set(f)
            fr.append(verts_of(mesh))
            for leg in ('f', 'h'):
                for n in 'LR':
                    gap = max(gap, (arm.pose.bones[f'{leg}Foot.{n}'].head - arm.pose.bones[f'{leg}Ik.{n}'].head).length)
        seam = float(np.linalg.norm(fr[0] - fr[-1], axis=1).max())
        st = max(float(np.percentile(np.linalg.norm(p[edges[:, 0]] - p[edges[:, 1]], axis=1) / rl, 99.9)) for p in fr)
        low = min(float(p[:, 2].min()) for p in fr)
        top = max(float(p[:, 2].max()) for p in fr)
        reach = max(float(np.linalg.norm(p, axis=1).max()) for p in fr)
        worst = max(worst, reach)
        low_i = int(np.argmin(np.min(np.array([p[:, 2] for p in fr]), axis=0)))
        gname = {g.index: g.name for g in mesh.vertex_groups}
        low_b = max(mesh.data.vertices[low_i].groups, key=lambda g: g.weight).group
        text = f'CHECK {act} 발 목표와 어긋남 {gap:.4f} m, 가장 낮은 곳 {gname[low_b]}, 이음새 {seam:.4f} m, 늘어남 {st:.2f}배, 최저 {low:.3f} m, 최고 {top:.3f} m, 원점에서 최대 {reach:.3f} m (상한 {Rmax:.3f})'
        if act in ('walk', 'run'):
            slide, v, who = 0.0, meta['speed'], ''
            for key, sel in feet.items():
                tr = np.array([p[sel].mean(0) for p in fr])
                down = tr[:, 2] < tr[:, 2].min() + 0.004
                for i in range(F):
                    if down[i] and down[i + 1]:
                        e = abs((tr[i + 1, 1] - tr[i, 1]) - v / FPS)
                        if e > slide:
                            slide, who = e, f'{key[0]}{key[1]}@{i}'
            text += f', 디딘 발 프레임당 오차 {slide:.4f} m ({who})'
        print(text)
        if reach > Rmax + 1e-6:
            raise SystemExit(f'상한을 넘었습니다: {act} {reach} > {Rmax}')
    return worst


def preview_actions(prev, arm, info):
    sc, cam = preview_setup((420, 420))
    shots = []
    for act, meta in info.items():
        use(arm, act)
        F = meta['frames']
        for j in range(4):
            sc.frame_set(round(F * j / 4))
            aim = Vector((0, -0.03, 0.3 if act != 'fly' else 0.45))
            for side, d in (('s', (-1, -0.15, 0.25)),) if act != 'fly' else (('s', (-1, -0.3, 0.3)), ('f', (-0.2, -1, 0.35))):
                d = Vector(d).normalized()
                cam.location = aim + d * 1.9
                cam.rotation_euler = (aim - cam.location).to_track_quat('-Z', 'Y').to_euler()
                path = os.path.join(prev, f'act-{act}{j}{side}.png')
                sc.render.filepath = path
                bpy.ops.render.render(write_still=True)
                shots.append(path)
    return shots


def main():
    args = sys.argv[sys.argv.index('--') + 1:]
    out = os.path.abspath(args[0])
    prev = os.path.abspath(args[1]) if len(args) > 1 and args[1] != '-' else None
    stage = args[2] if len(args) > 2 else 'all'
    os.makedirs(out, exist_ok=True)
    if prev:
        os.makedirs(prev, exist_ok=True)
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o)
    bpy.context.scene.render.fps = FPS
    fur, ear, parts = build_model()
    print('MODEL 털 면', len(fur.data.polygons), '귀 면', len(ear.data.polygons), '부품', len(parts))
    if prev and stage == 'model':
        for name, d in (('front', (0, -1, 0.25)), ('side', (-1, 0, 0.15)), ('back', (0, 1, 0.35)), ('three', (-0.8, -1, 0.5)), ('top', (0.1, -0.3, 1))):
            shoot(prev, f'model-{name}', d)
        return
    bones = skeleton()
    arm = make_rig(bones)
    mesh = bind(arm, fur, ear, parts, bones)
    rest = np.array([v.co for v in mesh.data.vertices])
    # 엉덩이: 골반·꼬리 첫 마디 무게가 절반 넘는 아랫부분(다리 정점은 빼야 몸통이 바닥 아래로 가라앉지 않음)
    gi = {g.name: g.index for g in mesh.vertex_groups}
    wr = np.zeros(len(rest))
    for v in mesh.data.vertices:
        for g in v.groups:
            if g.group in (gi.get('hips'), gi.get('tail0')):
                wr[v.index] += g.weight
    rump = np.where((wr > 0.5) & (rest[:, 2] < 0.22))[0]
    print('RUMP 정점', len(rump))
    # 1) 지금 크기로 앉혀 앉은 키를 재고, 2) 앉은 키가 0.55m가 되게 전체를 키운 뒤, 3) 동작을 만든다.
    an = Animator(arm, bones, 1.0)
    P = an.solve_sit(mesh, rump)
    an.new_action('_m')
    an.sit_pose(0, P)
    bpy.context.scene.frame_set(0)
    h0 = float(verts_of(mesh)[:, 2].max())
    k = SIT_HEIGHT / h0
    act = arm.animation_data.action
    arm.animation_data.action = None
    bpy.data.actions.remove(act)
    for b in arm.pose.bones:
        b.matrix_basis.identity()
        for c in list(b.constraints):
            b.constraints.remove(c)
    arm.scale = (k,) * 3
    bpy.ops.object.select_all(action='DESELECT')
    arm.select_set(True)
    mesh.select_set(True)
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    print('SCALE 처음 앉은 키', round(h0, 4), '배율', round(k, 4))
    an = Animator(arm, {n: (tuple(Vector(h) * k), tuple(Vector(t) * k), p, d) for n, (h, t, p, d) in bones.items()}, k)
    P = an.solve_sit(mesh, rump)
    info = {'idle': dict(frames=an.idle(P), speed=0.0)}
    if stage == 'sit':
        T = max(an.hips_moves)
        check(mesh, arm, info, bound(mesh, arm, T))
        if prev:
            preview_actions(prev, arm, info)
        return
    walk_offs = {('h', 'L'): 0.0, ('f', 'L'): 0.75, ('h', 'R'): 0.5, ('f', 'R'): 0.25}
    run_offs = {('h', 'L'): 0.0, ('h', 'R'): 0.06, ('f', 'L'): 0.5, ('f', 'R'): 0.56}
    f, v = an.gait('walk', stride=0.2, period=0.8, duty=0.66, lift=0.045, bob=0.006, offs=walk_offs, flex=0)
    info['walk'] = dict(frames=f, speed=v)
    f, v = an.gait('run', stride=0.4, period=0.5, duty=0.38, lift=0.06, bob=0.03, offs=run_offs, flex=6)
    info['run'] = dict(frames=f, speed=v)
    lift = FLY_LIFT * SIT_HEIGHT
    info['fly'] = dict(frames=an.fly(lift), speed=0.7)
    T = max(an.hips_moves)
    Rmax = bound(mesh, arm, T)
    worst = check(mesh, arm, info, Rmax)
    # 앉은 키 다시 확인
    use(arm, 'idle')
    bpy.context.scene.frame_set(0)
    sit = float(verts_of(mesh)[:, 2].max())
    rest_v = np.array([v.co for v in mesh.data.vertices])
    meta = {
        'sitHeight': round(sit, 4),
        'standLength': round(float(rest_v[:, 1].max() - rest_v[:, 1].min()), 4),
        'flyLift': round(lift, 4),
        'rMax': round(Rmax, 4),
        'reachMeasured': round(worst, 4),
        'hipsMoveMax': round(T, 4),
        'clips': {a: {'frames': m['frames'], 'seconds': round(m['frames'] / FPS, 4), 'speed': round(m['speed'], 4)} for a, m in info.items()},
    }
    print('INFO', json.dumps(meta, ensure_ascii=False))
    if prev:
        shots = preview_actions(prev, arm, info)
        print('PREVIEW', len(shots))
    # 내보내기: 정지(선) 자세, 동작은 NLA 트랙 순서대로(첫 동작이 쉬기여야 Scene Viewer가 쉬기를 보여 줌)
    arm.animation_data.action = None
    for b in arm.pose.bones:
        b.matrix_basis.identity()
    bpy.context.scene.frame_set(0)
    bpy.ops.object.select_all(action='DESELECT')
    arm.select_set(True)
    mesh.select_set(True)
    path = os.path.join(out, 'herongi.glb')
    # 예전 파일에 새 해시를 붙이지 않도록 먼저 지우고, 내보내기가 끝났는지 확인한다.
    for old in (path, os.path.join(out, 'model.json')):
        if os.path.exists(old):
            os.remove(old)
    result = bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True, export_yup=True, export_animations=True,
                              export_animation_mode='ACTIONS', export_force_sampling=True, export_def_bones=True,
                              export_image_format='AUTO', export_influence_nb=4, export_tangents=False)
    if 'FINISHED' not in result or not os.path.exists(path) or os.path.getsize(path) == 0:
        raise SystemExit(f'GLB 내보내기 실패: {result}')
    # 준비 스크립트가 이 GLB와 짝인지 대조할 수 있게 원본 GLB의 해시를 함께 적는다.
    import hashlib
    with open(path, 'rb') as fp:
        meta['glbSha256'] = hashlib.sha256(fp.read()).hexdigest()
    with open(os.path.join(out, 'model.json'), 'w', encoding='utf-8') as fp:
        json.dump(meta, fp, ensure_ascii=False, indent=2)
    print('OUT', path, os.path.getsize(path))


if __name__ == "__main__":
    main()
