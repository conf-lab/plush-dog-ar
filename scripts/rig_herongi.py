# 사진 기반 실사 메시(Hunyuan3D)에 뼈대·무게·동작을 넣어 GLB로 내보낸다. 설계 docs/design.md 15·20·23~25절.
# 사용: blender -b --factory-startup --python-exit-code 1 -P scripts/rig_herongi.py -- <원본 GLB> <출력 폴더> [미리보기 폴더|-] [단계: bones|sit|all]
# 좌표: 미터, 앞 -Y, 위 +Z, 강아지의 왼쪽 +X(오른쪽 -X). 기본 자세는 네 발로 선 자세.
# 동작·검사는 make_herongi.py(이전 절차 모델)의 Animator·check·bound를 그대로 쓴다.
import hashlib
import json
import math
import os
import sys

import bmesh
import mathutils.kdtree
import bpy
import numpy as np
from mathutils import Matrix, Quaternion, Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import make_herongi as mh  # noqa: E402

TAU = math.tau
FPS = mh.FPS
STAND_H = 0.52  # 임시 배율: 선 자세 높이를 이전 절차 모델과 비슷하게(동작 상수가 이 크기 기준)
FACES = 24000  # 줄인 뒤 삼각형 수 목표
TEX = 1024
MOTIONS = ['idle', 'walk', 'run', 'fly']
CLIPS = MOTIONS + ['pet', 'pawL', 'pawR']


def fail(msg):
    raise SystemExit('실패: ' + msg)


# ---------- 가져오기·정리 ----------
def import_mesh(src):
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o)
    bpy.ops.import_scene.gltf(filepath=src)
    meshes = [o for o in bpy.data.objects if o.type == 'MESH']
    for o in [o for o in bpy.data.objects if o.type != 'MESH']:
        bpy.data.objects.remove(o)
    bpy.ops.object.select_all(action='DESELECT')
    for o in meshes:
        o.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    if len(meshes) > 1:
        bpy.ops.object.join()
    ob = bpy.context.view_layer.objects.active
    ob.parent = None
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    ob.name = 'herongi'
    # UV 경계마다 갈라진 정점을 다시 붙인다(UV는 면 모서리마다 남는다).
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.mesh.remove_doubles(threshold=1e-5)
    bpy.ops.object.mode_set(mode='OBJECT')
    return ob


def components(bm, verts=None):
    """연결 성분(정점 인덱스 목록), 큰 순. verts가 있으면 그 정점만으로."""
    allowed = None if verts is None else set(verts)
    seen, out = set(), []
    for v in bm.verts:
        if v.index in seen or (allowed is not None and v.index not in allowed):
            continue
        stack, comp = [v], []
        seen.add(v.index)
        while stack:
            a = stack.pop()
            comp.append(a.index)
            for e in a.link_edges:
                b = e.other_vert(a)
                if b.index not in seen and (allowed is None or b.index in allowed):
                    seen.add(b.index)
                    stack.append(b)
        out.append(comp)
    out.sort(key=len, reverse=True)
    return out


def clean(ob):
    """떨어진 작은 조각을 지운다(리본처럼 분홍인 조각은 남긴다)."""
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bm.verts.ensure_lookup_table()
    comps = components(bm)
    total = len(bm.verts)
    print('COMPS', len(comps), [len(c) for c in comps[:6]])
    small = [c for c in comps[1:] if len(c) < 0.003 * total]
    keep = [c for c in small if is_pink(ob, bm, c)]
    if keep:
        print('CLEAN 분홍 조각을 남김', [len(c) for c in keep])
    drop = [i for c in small if not any(c is k for k in keep) for i in c]
    if drop:
        bmesh.ops.delete(bm, geom=[bm.verts[i] for i in drop], context='VERTS')
    bm.to_mesh(ob.data)
    bm.free()
    print('CLEAN 지운 정점', len(drop))


def is_pink(ob, bm, verts):
    """조각의 텍스처 평균색이 분홍(리본)인가. 조각 면의 UV 위치에서 색을 읽는다."""
    img = None
    for slot in ob.material_slots:
        if slot.material and slot.material.use_nodes:
            for n in slot.material.node_tree.nodes:
                if n.type == 'TEX_IMAGE' and n.image:
                    img = n.image
    uv = bm.loops.layers.uv.active
    if img is None or uv is None:
        return False
    w, h = img.size
    px = np.empty(w * h * 4, np.float32)
    img.pixels.foreach_get(px)
    px = px.reshape(h, w, 4)
    vs = set(verts)
    bm.faces.ensure_lookup_table()
    cols = []
    for f in bm.faces:
        if all(v.index in vs for v in f.verts):
            for l in f.loops:
                u, v = l[uv].uv
                cols.append(px[int(min(h - 1, max(0, v * h))) % h, int(min(w - 1, max(0, u * w))) % w, :3])
    if not cols:
        return False
    r, g, b = np.mean(cols, 0)
    return bool(r > g + 0.15 and b > g + 0.05)


def proximity_components(P, idx, r):
    """idx 정점들을 서로 r 안이면 같은 무리로 묶는다(메시 연결과 상관없이). 큰 무리부터."""
    kd = mathutils.kdtree.KDTree(len(idx))
    for k, i in enumerate(idx):
        kd.insert(P[i], k)
    kd.balance()
    parent = list(range(len(idx)))

    def root(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    for k, i in enumerate(idx):
        for _, j, _ in kd.find_range(P[i], r):
            a, b = root(k), root(j)
            if a != b:
                parent[a] = b
    groups = {}
    for k in range(len(idx)):
        groups.setdefault(root(k), []).append(int(idx[k]))
    return sorted(groups.values(), key=len, reverse=True)


def decimate(ob):
    tris = sum(len(p.vertices) - 2 for p in ob.data.polygons)
    if tris > FACES:
        m = ob.modifiers.new('dec', 'DECIMATE')
        m.ratio = FACES / tris
        m.use_collapse_triangulate = True
        bpy.context.view_layer.objects.active = ob
        bpy.ops.object.modifier_apply(modifier=m.name)
    tris = sum(len(p.vertices) - 2 for p in ob.data.polygons)
    print('DECIMATE 삼각형', tris, '정점', len(ob.data.vertices))


def coords(ob):
    a = np.empty(len(ob.data.vertices) * 3, np.float32)
    ob.data.vertices.foreach_get('co', a)
    return a.reshape(-1, 3)


def set_coords(ob, a):
    ob.data.vertices.foreach_set('co', a.astype(np.float32).ravel())
    ob.data.update()


# ---------- 발·기준점 ----------
def find_feet(ob):
    """바닥 3cm 안 정점을 연결 성분으로 묶어 발 4개를 찾는다(설계 25.6·24.7)."""
    P = coords(ob)
    low = np.where(P[:, 2] < P[:, 2].min() + 0.03)[0]
    # 설계 24.7: 정점 간 1.5cm 이내면 같은 발(메시가 끊겨 있어도 한 발로)
    comps = proximity_components(P, low, 0.015)
    big = [c for c in comps if len(c) >= 30][:4]
    if len(big) < 4:
        fail(f'발 4개를 찾지 못했습니다(30정점 이상 무리 {len(big)}개, 크기 {[len(c) for c in comps[:6]]})')
    feet = [P[c] for c in big]
    cs = [f.mean(0) for f in feet]
    for i in range(4):
        for j in range(i + 1, 4):
            gap = min(np.linalg.norm(feet[i][:, None, :2] - feet[j][None, :, :2], axis=2).min(), 1e9)
            if gap < 0.03:
                fail(f'발 {i}와 {j}가 3cm 안으로 붙어 있습니다({gap:.3f} m)')
    order = sorted(range(4), key=lambda i: cs[i][1])
    front, hind = order[:2], order[2:]
    out = {}
    for leg, pair in (('f', front), ('h', hind)):
        if np.sign(cs[pair[0]][0]) == np.sign(cs[pair[1]][0]):
            fail(f'{leg} 발 두 개가 같은 쪽에 있습니다')
        for i in pair:
            n = 'L' if cs[i][0] > 0 else 'R'
            out[(leg, n)] = feet[i]
    return out


def landmarks(ob, feet):
    P = coords(ob)
    fc = {k: v.mean(0) for k, v in feet.items()}
    yf = (fc[('f', 'L')][1] + fc[('f', 'R')][1]) / 2
    yh = (fc[('h', 'L')][1] + fc[('h', 'R')][1]) / 2
    span = yh - yf
    if span <= 0:
        fail('앞발이 뒷발보다 뒤에 있습니다(방향 오류)')
    mid = (P[:, 1] > yf + 0.2 * span) & (P[:, 1] < yh - 0.2 * span) & (np.abs(P[:, 0]) < 0.04)
    belly, back = float(np.percentile(P[mid, 2], 2)), float(np.percentile(P[mid, 2], 98))
    zc = (belly + back) / 2
    # 머리: 앞발보다 앞, 등보다 높은 곳. 코끝은 그중 가장 앞(혀는 낮아서 빠짐).
    headv = P[(P[:, 1] < yf) & (P[:, 2] > back * 0.95)]
    nose = headv[np.argmin(headv[:, 1])]
    top = float(headv[:, 2].max())
    xmax = float(np.abs(headv[:, 0]).max())
    core = headv[np.abs(headv[:, 0]) < 0.55 * xmax]
    hc = core.mean(0)
    # 귀: 머리 무리 중 옆으로 가장 바깥(머리 폭의 70% 밖). 앞다리 윗부분도 귀만큼 바깥이라,
    # 귀 끝은 머리 크기로 정한 높이(머리 중심 - 머리 반길이 × 1.9) 아래로는 찾지 않는다.
    hl = hc[1] - nose[1]
    ear_low = hc[2] - 1.9 * hl
    ears = {}
    for n, s in (('L', 1), ('R', -1)):
        e = P[(P[:, 1] < yf + 0.1 * span) & (P[:, 1] > nose[1]) & (s * P[:, 0] > 0.7 * xmax) & (P[:, 2] > ear_low - 0.01)]
        if len(e) < 30:
            fail(f'귀({n})를 찾지 못했습니다')
        tip = e[np.argmin(e[:, 2])]
        root = e[e[:, 2] > np.percentile(e[:, 2], 85)].mean(0)
        ears[n] = (root, tip)
    # 꼬리: 뒷발 뒤에서 몸 폭이 좁아지는 곳부터 끝까지, 구간마다 중심선
    width = float(np.abs(P[mid, 0]).max()) if mid.any() else 0.1
    body_w = float(np.abs(P[(P[:, 1] > yf) & (P[:, 1] < yh) & (P[:, 2] > belly)][:, 0]).max())
    ymax = float(P[:, 1].max())
    bins = np.linspace(yh, ymax, 41)
    line = []
    for a, b in zip(bins, bins[1:]):
        s = P[(P[:, 1] >= a) & (P[:, 1] < b) & (P[:, 2] > belly * 0.6)]
        if len(s) < 5:
            continue
        line.append(((a + b) / 2, float(np.abs(s[:, 0]).max()), float(s[:, 2].mean()), float(s[:, 2].max() - s[:, 2].min())))
    base_i = next((i for i, (_, w, _, _) in enumerate(line) if w < 0.38 * body_w), None)
    if base_i is None:
        fail('꼬리를 찾지 못했습니다')
    tail = line[base_i:]
    tail_r = float(np.median([t[3] for t in tail])) / 2
    return dict(yf=yf, yh=yh, span=span, belly=belly, back=back, zc=zc, nose=nose, top=top, hc=hc, ears=ears, head_x=xmax, ear_low=ear_low,
                tail=tail, tail_r=tail_r, feet=fc, foot_pts=feet, width=width, body_w=body_w)


def skeleton(L):
    """make_herongi.skeleton과 같은 이름·구조로, 기준점에 맞춰 세운다. 이름 → (머리, 꼬리, 부모, 변형)"""
    yf, yh, sp, zc = L['yf'], L['yh'], L['span'], L['zc']
    hc, nose = L['hc'], L['nose']
    hl = hc[1] - nose[1]  # 머리 중심~코끝
    neck_top = (0.0, hc[1] + 0.55 * hl, hc[2] - 0.25 * hl)
    chest_t = (0.0, yf - 0.14 * sp, zc + 0.06 * sp)
    b = {
        'root': ((0, 0, 0), (0, -0.05, 0), None, True),
        'hips': ((0, yh + 0.12 * sp, zc), (0, yh - 0.36 * sp, zc), 'root', True),
        'spine': ((0, yh - 0.36 * sp, zc), (0, yf + 0.2 * sp, zc + 0.01 * sp), 'hips', True),
        'chest': ((0, yf + 0.2 * sp, zc + 0.01 * sp), chest_t, 'spine', True),
        'neck': (chest_t, neck_top, 'chest', True),
        'head': (neck_top, (0.0, nose[1] + 0.2 * hl, hc[2] + 0.15 * hl), 'neck', True),
    }
    # 꼬리 4마디: 꼬리 시작~끝 중심선을 고르게 나눈 5점
    t = L['tail']
    ys = np.array([p[0] for p in t])
    zs = np.array([p[2] for p in t])
    pts = []
    for k in np.linspace(0, 1, 5):
        y = ys[0] + (ys[-1] - ys[0]) * k
        pts.append((0.0, float(y), float(np.interp(y, ys, zs))))
    pts[0] = (0.0, pts[0][1] - 0.04 * sp, max(pts[0][2], zc + 0.1 * (L['back'] - zc)))
    parent = 'hips'
    for i, (a, c) in enumerate(zip(pts, pts[1:])):
        b[f'tail{i}'] = (a, c, parent, True)
        parent = f'tail{i}'
    for n in 'LR':
        root, tip = L['ears'][n]
        root = Vector((root[0] * 0.85, root[1], root[2]))
        tip = Vector(tip)
        midp = root + (tip - root) * 0.45
        b[f'ear1.{n}'] = (tuple(root), tuple(midp), 'head', True)
        b[f'ear2.{n}'] = (tuple(midp), tuple(tip), f'ear1.{n}', True)
        for leg, top_bone in (('f', 'chest'), ('h', 'hips')):
            fp = L['foot_pts'][(leg, n)]
            c = fp.mean(0)
            x = float(c[0])
            y = float(c[1])
            toe_y = float(fp[:, 1].min()) + 0.25 * float(fp[:, 1].max() - fp[:, 1].min())
            knee_dy = 0.012 if leg == 'f' else -0.018
            upper = (x, y, zc * 0.95)
            knee = (x, y + knee_dy * sp / 0.25, zc * 0.55)
            ankle = (x, y, zc * 0.19)
            toe = (x, min(toe_y, y - 0.02), zc * 0.075)
            b[f'{leg}Upper.{n}'] = (upper, knee, top_bone, True)
            b[f'{leg}Lower.{n}'] = (knee, ankle, f'{leg}Upper.{n}', True)
            b[f'{leg}Foot.{n}'] = (ankle, toe, f'{leg}Lower.{n}', True)
            b[f'{leg}Ik.{n}'] = (ankle, toe, None, False)
    return b


# ---------- 무게(복셀 대리 메시에서 옮기기) ----------
def ear_mask(ob, L):
    """귀 뼈 무게를 머리 옆 바깥(귀)에만 남기고 나머지는 머리로 옮긴다(볼·목이 날개처럼 늘어나지 않게, 설계 15)."""
    groups = ob.vertex_groups
    gi = {g.name: g.index for g in groups}
    head = gi['head']
    xmax = L['head_x']
    moved = 0
    for v in ob.data.vertices:
        ws = {g.group: g.weight for g in v.groups if g.weight > 1e-4}
        mz = mh.smooth((v.co.z - (L['ear_low'] - 0.03)) / 0.03)
        for n, s in (('L', 1), ('R', -1)):
            lat = s * v.co.x
            m = mh.smooth((lat - 0.58 * xmax) / (0.17 * xmax)) * mz
            for b in (f'ear1.{n}', f'ear2.{n}'):
                w = ws.get(gi[b], 0.0)
                if w > 0 and m < 1:
                    ws[gi[b]] = w * m
                    ws[head] = ws.get(head, 0.0) + w * (1 - m)
                    moved += 1
        keep = sorted(((w, g) for g, w in ws.items() if w > 1e-4), reverse=True)[:4]
        total = sum(w for w, _ in keep)
        for g in list(v.groups):
            groups[g.group].remove([v.index])
        for w, g in keep:
            groups[g].add([v.index], w / total, 'REPLACE')
    print('EAR 귀 무게를 줄인 정점', moved)


def bind(ob, arm, bones, L):
    """자동 무게를 대리 메시(복셀 리메시, 닫힌 메시)에 주고 실제 메시로 옮긴다. 무게 없는 정점 0개, 정점당 4개, 합 1."""
    proxy = ob.copy()
    proxy.data = ob.data.copy()
    bpy.context.scene.collection.objects.link(proxy)
    proxy.name = 'proxy'
    m = proxy.modifiers.new('vox', 'REMESH')
    m.mode, m.voxel_size = 'VOXEL', 0.006
    bpy.context.view_layer.objects.active = proxy
    bpy.ops.object.modifier_apply(modifier=m.name)
    bpy.ops.object.select_all(action='DESELECT')
    proxy.select_set(True)
    arm.select_set(True)
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.parent_set(type='ARMATURE_AUTO')
    empty_p = sum(1 for v in proxy.data.vertices if not any(g.weight > 1e-4 for g in v.groups))
    print('BIND 대리 메시 정점', len(proxy.data.vertices), '무게 없는 정점', empty_p)
    for g in proxy.vertex_groups:
        if g.name not in ob.vertex_groups:
            ob.vertex_groups.new(name=g.name)
    dt = ob.modifiers.new('dt', 'DATA_TRANSFER')
    dt.object = proxy
    dt.use_vert_data = True
    dt.data_types_verts = {'VGROUP_WEIGHTS'}
    dt.vert_mapping = 'POLYINTERP_NEAREST'
    dt.layers_vgroup_select_src = 'ALL'
    dt.layers_vgroup_select_dst = 'NAME'
    bpy.context.view_layer.objects.active = ob
    bpy.ops.object.modifier_apply(modifier=dt.name)
    bpy.data.objects.remove(proxy)
    # 정리: 정점당 4개, 합 1. 빈 정점은 가장 가까운 변형 뼈로.
    groups = ob.vertex_groups
    deform = [n for n, x in bones.items() if x[3] and n != 'root']
    heads = {n: (Vector(bones[n][0]) + Vector(bones[n][1])) / 2 for n in deform}
    filled = 0
    for v in ob.data.vertices:
        ws = sorted(((g.weight, g.group) for g in v.groups if g.weight > 1e-4), reverse=True)[:4]
        for g in list(v.groups):
            groups[g.group].remove([v.index])
        if not ws:
            filled += 1
            near = min(deform, key=lambda n: (heads[n] - v.co).length)
            ws = [(1.0, groups[near].index)]
        total = sum(w for w, _ in ws)
        for w, gi in ws:
            groups[gi].add([v.index], w / total, 'REPLACE')
    ear_mask(ob, L)
    empty = len(ob.data.vertices) - sum(1 for v in ob.data.vertices if v.groups)
    if filled > 0.01 * len(ob.data.vertices):
        fail(f'무게가 빈 정점이 너무 많습니다({filled})')
    if empty:
        fail(f'무게 없는 정점 {empty}개')
    ob.parent = arm
    mod = ob.modifiers.new('arm', 'ARMATURE')
    mod.object = arm
    print('BIND 실제 메시 정점', len(ob.data.vertices), '가까운 뼈로 채운 정점', filled)


# ---------- 새 동작 ----------
# 날기 귀(설계 27절): 실사 귀는 길고 넓어 옆으로 크게 펼치면 코끼리 귀처럼 보인다.
# 뒤로 젖혀 바람에 날리듯 두고, 펼침·퍼덕임은 작게. 값: 펼침(도), 젖힘(도), 퍼덕임(도), 끝마디 추가 젖힘(도)
FLY_EARS = tuple(float(v) for v in os.environ.get('HERONGI_FLY_EARS', '20,2,14,10').split(','))


RUN_EARS = tuple(float(v) for v in os.environ.get('HERONGI_RUN_EARS', '8,6').split(','))


class Anim(mh.Animator):
    RUN_EARS = RUN_EARS
    def fly(self, lift):
        """상상한 날기: 몸을 쭉 펴고(슈퍼맨 자세) 귀는 뒤로 젖혀 바람에 날리며 작게 퍼덕인다."""
        out, back, flap, tip = FLY_EARS
        print('FLY_EARS', FLY_EARS, 'RUN_EARS', RUN_EARS)
        K = self.K
        self.new_action('fly')
        T = 1.0  # 퍼덕임 두 번
        F = round(T * FPS)
        for f in range(F + 1):
            p = f / F
            w = math.sin(TAU * 2 * p)
            hz = lift + 0.012 * K * math.sin(TAU * 2 * p - 1.2)
            self.rot(f, 'root')
            self.rot(f, 'hips', x=-4 + 1.5 * w, loc=(0, 0, hz))
            self.rot(f, 'spine', x=1.0 * w)
            self.rot(f, 'chest', x=-1.5)
            self.rot(f, 'neck', x=-8)
            self.rot(f, 'head', x=-6 + 2 * w)
            self.tail(f, p * 2, 10, lift=-35)
            for n, sg in (('L', 1), ('R', -1)):
                k = math.sin(TAU * 2 * p)
                k2 = math.sin(TAU * 2 * p - 0.9)
                # 끝마디는 뿌리보다 늦게 따라와 천처럼 나부낀다
                self.rot(f, f'ear1.{n}', x=-back, y=-sg * (out + flap * k))
                self.rot(f, f'ear2.{n}', x=-tip + 0.6 * flap * k2, y=-sg * (0.2 * out + 0.5 * flap * k2))
            for n in 'LR':
                self.foot(f, 'f', n, -0.11 * K, hz + 0.1 * K, pitch=-70)
                self.foot(f, 'h', n, 0.12 * K, hz + 0.09 * K, pitch=75)
        self.stash()
        return F

    def pet(self, P):
        """쓰다듬기(반복 2초): 고개를 기울여 기대고, 꼬리를 빠르게 흔들고, 몸을 살랑, 귀를 뒤로."""
        self.new_action('pet')
        F = 2 * FPS
        for f in range(F + 1):
            t = f / FPS
            br = math.sin(TAU * t / 2)
            lean = 0.5 - 0.5 * math.cos(TAU * t / 2)  # 0→1→0
            self.sit_pose(f, P, br, tilt=-16 * lean - 4, look=-6 * lean)
            self.rot(f, 'spine', x=P['bend'] - 0.8 * br, z=3 * math.sin(TAU * t * 1.5))
            self.tail(f, t / 0.25, 24, lift=12, xs=P['tail'])
            self.ears(f, t / 1.0, 2, back=12)
        self.stash()
        return F

    def paw(self, P, n):
        """손(한 번, 3초): n쪽 앞발을 앞으로 들어 가슴 높이까지 내밀고 유지(까딱), 내려놓기. 끝 자세 = 쉬기 첫 자세."""
        K = self.K
        name = f'paw{n}'
        self.new_action(name)
        F = 3 * FPS
        s = 1 if n == 'L' else -1
        for f in range(F + 1):
            t = f / FPS
            up = mh.smooth(t / 0.6) * (1 - mh.smooth((t - 2.3) / 0.7))
            br = math.sin(TAU * t / 3)
            wig = math.sin(TAU * t * 2.0) * mh.smooth((t - 0.6) / 0.2) * (1 - mh.smooth((t - 2.1) / 0.2))
            self.sit_pose(f, P, br, tilt=8 * s * up, look=0)
            # 몸을 반대쪽으로 살짝 기울여 무게를 옮긴다
            self.rot(f, 'chest', x=P['bend'] - 0.6 * br, y=-5 * s * up)
            self.foot(f, 'f', n, P['fdy'] - 0.09 * K * up, (0.19 * K + 0.012 * K * wig) * up, pitch=-60 * up)
            self.tail(f, t / 1.0, 9 + 10 * up, xs=P['tail'])
            self.ears(f, t / 3, 3)
        self.stash()
        return F


# ---------- 측정 ----------
def skin_arrays(mesh, arm):
    """정지 자세 정점, 정점별 (뼈 인덱스 4, 무게 4), 뼈 이름 목록"""
    names = [b.name for b in arm.data.bones]
    idx = {n: i for i, n in enumerate(names)}
    gname = {g.index: g.name for g in mesh.vertex_groups}
    nv = len(mesh.data.vertices)
    J = np.zeros((nv, 4), np.int32)
    W = np.zeros((nv, 4), np.float32)
    for v in mesh.data.vertices:
        ws = sorted(((g.weight, idx[gname[g.group]]) for g in v.groups if g.weight > 1e-4), reverse=True)[:4]
        for k, (w, j) in enumerate(ws):
            J[v.index, k], W[v.index, k] = j, w
    rest = np.array([v.co for v in mesh.data.vertices], np.float32)
    return rest, J, W, names


def local_pose(arm):
    """지금 프레임의 뼈별 부모 기준 변환(구운 결과, 제약 포함) → (회전 쿼터니언, 이동)"""
    out = {}
    for pb in arm.pose.bones:
        m = pb.matrix if pb.parent is None else pb.parent.matrix.inverted() @ pb.matrix
        loc, rot, _ = m.decompose()
        out[pb.name] = (rot, loc)
    return out


def fk_skin(arm, pose, rest, J, W, names):
    """three.js와 같은 방식(부모 기준 회전·이동을 섞은 뒤 FK, 선형 스키닝)으로 정점 위치"""
    bones = arm.data.bones
    world = {}
    for b in bones:  # bones는 부모가 먼저 나온다
        rot, loc = pose[b.name]
        m = Matrix.Translation(loc) @ rot.to_matrix().to_4x4()
        world[b.name] = m if b.parent is None else world[b.parent.name] @ m
    M = np.stack([np.array(world[n] @ bones[n].matrix_local.inverted()) for n in names])
    hom = np.concatenate([rest, np.ones((len(rest), 1), np.float32)], 1)
    out = np.zeros((len(rest), 3), np.float32)
    for k in range(4):
        Mk = M[J[:, k]]
        out += W[:, k:k + 1] * np.einsum('nij,nj->ni', Mk, hom)[:, :3]
    return out


def blend(a, b, w):
    return {n: (a[n][0].slerp(b[n][0], w), a[n][1].lerp(b[n][1], w)) for n in a}


def reach(mesh, arm, info):
    """모든 클립의 모든 프레임과 클립 쌍 25·50·75% 섞기 표본의 원점 기준 최대 3차원 거리·수평 거리"""
    rest, J, W, names = skin_arrays(mesh, arm)
    sc = bpy.context.scene
    poses = {}
    worst3 = worstH = 0.0
    for act, meta in info.items():
        mh.use(arm, act)
        F = meta['frames']
        poses[act] = []
        for f in range(F + 1):
            sc.frame_set(f)
            p = local_pose(arm)
            poses[act].append(p)
            v = fk_skin(arm, p, rest, J, W, names)
            worst3 = max(worst3, float(np.linalg.norm(v, axis=1).max()))
            worstH = max(worstH, float(np.hypot(v[:, 0], v[:, 1]).max()))
    acts = list(info)
    for i in range(len(acts)):
        for j in range(i + 1, len(acts)):
            A, B = poses[acts[i]], poses[acts[j]]
            for k in range(6):
                pa, pb = A[k * (len(A) - 1) // 5], B[k * (len(B) - 1) // 5]
                for w in (0.25, 0.5, 0.75):
                    v = fk_skin(arm, blend(pa, pb, w), rest, J, W, names)
                    worst3 = max(worst3, float(np.linalg.norm(v, axis=1).max()))
                    worstH = max(worstH, float(np.hypot(v[:, 0], v[:, 1]).max()))
    arm.animation_data.action = None
    return worst3, worstH


TOUCH = {  # 부위 → 뼈
    'head': ['head', 'neck'],
    'body': ['chest', 'spine', 'hips'],
    'ear': ['ear1.L', 'ear2.L', 'ear1.R', 'ear2.R'],
    'front': [f'f{p}.{n}' for p in ('Upper', 'Lower', 'Foot') for n in 'LR'],
    'hind': [f'h{p}.{n}' for p in ('Upper', 'Lower', 'Foot') for n in 'LR'],
    'tail': [f'tail{i}' for i in range(4)],
}


def touch_capsules(mesh, arm):
    """뼈마다 캡슐(정지 자세 메시 좌표의 선분 a·b와 반경 r). 설계 24.1·25.5"""
    rest, J, W, names = skin_arrays(mesh, arm)
    top = J[:, 0]
    caps = {}
    part_of = {bn: part for part, bl in TOUCH.items() for bn in bl}
    # 부모가 먼저 오도록 뼈 순서대로(정점이 적은 뼈는 부모 캡슐 반경을 빌린다)
    for b in arm.data.bones:
        bn = b.name
        if bn not in part_of:
            continue
        part = part_of[bn]
        h, t = Vector(b.head_local), Vector(b.tail_local)
        d = (t - h).normalized()
        sel = rest[top == names.index(bn)]
        if len(sel) >= 20:
            proj = (sel - np.array(h)) @ np.array(d)
            lo, hi = np.percentile(proj, 5), np.percentile(proj, 95)
            a, c = h + d * float(lo), h + d * float(hi)
            seg = np.array(c - a)
            L2 = float(seg @ seg)
            u = np.clip(((sel - np.array(a)) @ seg) / max(L2, 1e-9), 0, 1)
            dist = np.linalg.norm(sel - (np.array(a) + u[:, None] * seg), axis=1)
            r = float(np.percentile(dist, 90))
        else:
            parent = b.parent.name if b.parent else None
            if parent not in caps:
                fail(f'터치 캡슐을 만들 수 없습니다: {bn}')
            a, c, r = h, t, caps[parent]['r'] * 0.6
            print('TOUCH', bn, '정점이 적어 부모 반경을 빌림', len(sel))
        caps[bn] = dict(part=part, a=tuple(a), b=tuple(c), r=r)
    return caps


def coverage(mesh, arm, caps, info):
    """정지 자세·각 클립 4프레임에서 표면 정점이 캡슐(+1cm) 안에 드는 비율(전체·부위별)"""
    rest, J, W, names = skin_arrays(mesh, arm)
    sc = bpy.context.scene
    part_of = {}
    for part, bl in TOUCH.items():
        for bn in bl:
            part_of[names.index(bn)] = part
    vpart = np.array([part_of.get(j, 'body' if names[j] in ('root',) else None) for j in J[:, 0]], object)
    worst_all, worst_part = 1.0, {}
    frames = [(None, 0)] + [(a, round(m['frames'] * k / 4)) for a, m in info.items() for k in range(4)]
    for act, f in frames:
        if act:
            mh.use(arm, act)
            sc.frame_set(f)
            pose = local_pose(arm)
        else:
            arm.animation_data.action = None
            for pb in arm.pose.bones:
                pb.matrix_basis.identity()
            sc.frame_set(0)
            pose = local_pose(arm)
        v = fk_skin(arm, pose, rest, J, W, names)
        # 캡슐도 같은 자세로 옮긴다
        bones = arm.data.bones
        world = {}
        for b in bones:
            rot, loc = pose[b.name]
            m = Matrix.Translation(loc) @ rot.to_matrix().to_4x4()
            world[b.name] = m if b.parent is None else world[b.parent.name] @ m
        inside = np.zeros(len(v), bool)
        for bn, c in caps.items():
            M = world[bn] @ bones[bn].matrix_local.inverted()
            a, b = np.array(M @ Vector(c['a'])), np.array(M @ Vector(c['b']))
            seg = b - a
            L2 = float(seg @ seg)
            u = np.clip(((v - a) @ seg) / max(L2, 1e-9), 0, 1)
            dist = np.linalg.norm(v - (a + u[:, None] * seg), axis=1)
            inside |= dist <= c['r'] + 0.01
        worst_all = min(worst_all, float(inside.mean()))
        for part in TOUCH:
            sel = vpart == part
            if sel.any():
                worst_part[part] = min(worst_part.get(part, 1.0), float(inside[sel].mean()))
    arm.animation_data.action = None
    print('TOUCH 덮임률 전체', round(worst_all, 3), {k: round(x, 3) for k, x in worst_part.items()})
    if worst_all < 0.9 or any(x < 0.85 for x in worst_part.values()):
        fail('터치 캡슐 덮임률이 기준(전체 90%, 부위 85%)보다 낮습니다')


# ---------- 재질·미리보기 ----------
def prepare_material(ob):
    m = ob.material_slots[0].material
    m.name = 'fur'
    bsdf = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    bsdf.inputs['Metallic'].default_value = 0.0
    bsdf.inputs['Roughness'].default_value = 0.95
    img = next(n.image for n in m.node_tree.nodes if n.type == 'TEX_IMAGE')
    if img.size[0] > TEX:
        img.scale(TEX, TEX)
    img.name = 'fur'
    img.file_format = 'JPEG'
    for o in bpy.data.objects:
        if o.type == 'MESH' and o is not ob:
            o.data.materials.clear()
    print('TEX', img.size[:])


def preview_shots(prev, name, aim, dirs, res=(420, 420), dist=1.9):
    sc, cam = mh.preview_setup(res)
    out = []
    for side, d in dirs:
        d = Vector(d).normalized()
        cam.location = Vector(aim) + d * dist
        cam.rotation_euler = (Vector(aim) - cam.location).to_track_quat('-Z', 'Y').to_euler()
        path = os.path.join(prev, f'{name}{side}.png')
        sc.render.filepath = path
        bpy.ops.render.render(write_still=True)
        out.append(path)
    return out


def preview_bones(prev, arm, mesh):
    """뼈 위치 확인용: 메시를 반투명 대신 뼈 머리에 작은 구를 놓고 찍는다."""
    marks = []
    for b in arm.data.bones:
        for p in (b.head_local, b.tail_local):
            bpy.ops.mesh.primitive_uv_sphere_add(radius=0.008, location=p)
            s = bpy.context.active_object
            mat = bpy.data.materials.get('mark') or bpy.data.materials.new('mark')
            mat.diffuse_color = (1, 0, 0, 1)
            s.data.materials.append(mat)
            s.show_in_front = True
            marks.append(s)
    mesh.hide_render = True
    sc, _ = mh.preview_setup((420, 420))
    sc.display.shading.color_type = 'MATERIAL'
    preview_shots(prev, 'bones-', (0, 0, 0.25), (('s', (-1, 0, 0.1)), ('f', (0, -1, 0.15)), ('t', (0.01, 0, 1))), dist=1.6)
    mesh.hide_render = False
    preview_shots(prev, 'mesh-', (0, 0, 0.25), (('s', (-1, 0, 0.1)), ('f', (0, -1, 0.15)), ('t', (0.01, 0, 1))), dist=1.6)
    for s in marks:
        bpy.data.objects.remove(s)


# ---------- 본체 ----------
def main():
    args = sys.argv[sys.argv.index('--') + 1:]
    src = os.path.abspath(args[0])
    out = os.path.abspath(args[1])
    prev = os.path.abspath(args[2]) if len(args) > 2 and args[2] != '-' else None
    stage = args[3] if len(args) > 3 else 'all'
    os.makedirs(out, exist_ok=True)
    if prev:
        os.makedirs(prev, exist_ok=True)
    bpy.context.scene.render.fps = FPS
    ob = import_mesh(src)
    clean(ob)
    decimate(ob)
    P = coords(ob)
    P *= STAND_H / float(P[:, 2].max() - P[:, 2].min())
    P[:, 2] -= P[:, 2].min()
    set_coords(ob, P)
    feet = find_feet(ob)
    c = np.mean([f.mean(0) for f in feet.values()], axis=0)
    P[:, 0] -= c[0]
    P[:, 1] -= c[1]
    set_coords(ob, P)
    feet = find_feet(ob)
    L = landmarks(ob, feet)
    print('LAND', {k: (round(float(v), 4) if isinstance(v, (float, np.floating)) else None) for k, v in L.items() if not isinstance(v, (dict, list, np.ndarray))},
          'nose', np.round(L['nose'], 3), 'hc', np.round(L['hc'], 3), 'tail_r', round(L['tail_r'], 4))
    mh.TAIL_R = L['tail_r'] + 0.006
    bones = skeleton(L)
    arm = mh.make_rig(bones)
    prepare_material(ob)
    if stage == 'bones':
        if prev:
            preview_bones(prev, arm, ob)
        return
    bind(ob, arm, bones, L)
    mesh = ob
    rest = coords(mesh)
    gi = {g.name: g.index for g in mesh.vertex_groups}
    wr = np.zeros(len(rest))
    for v in mesh.data.vertices:
        for g in v.groups:
            if g.group in (gi.get('hips'), gi.get('tail0')):
                wr[v.index] += g.weight
    # 엉덩이: 골반·꼬리 첫 마디 무게가 큰, 뒷발보다 뒤쪽 몸통 아래 절반(앉을 때 바닥에 닿는 곳)
    rump = np.where((wr > 0.3) & (rest[:, 2] < L['zc']) & (rest[:, 1] > L['yh'] - 0.1 * L['span']))[0]
    print('RUMP 정점', len(rump))
    if len(rump) < 20:
        fail('엉덩이 정점을 찾지 못했습니다')
    # 1) 지금 크기로 앉혀 앉은 키를 재고, 2) 앉은 키가 0.55m가 되게 전체를 키운 뒤, 3) 동작을 만든다(설계 25.6).
    an = Anim(arm, bones, 1.0)
    Ps = an.solve_sit(mesh, rump)
    an.new_action('_m')
    an.sit_pose(0, Ps)
    an.tail(0, 0, 0, xs=Ps['tail'])
    bpy.context.scene.frame_set(0)
    h0 = float(mh.verts_of(mesh)[:, 2].max())
    k = mh.SIT_HEIGHT / h0
    act = arm.animation_data.action
    arm.animation_data.action = None
    bpy.data.actions.remove(act)
    for b in arm.pose.bones:
        b.matrix_basis.identity()
        for cns in list(b.constraints):
            b.constraints.remove(cns)
    arm.scale = (k,) * 3
    bpy.ops.object.select_all(action='DESELECT')
    arm.select_set(True)
    mesh.select_set(True)
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    print('SCALE 처음 앉은 키', round(h0, 4), '배율', round(k, 4))
    mh.TAIL_R *= k
    # 최종 배율에서 발 다시 검사(선 자세)
    find_feet(mesh)
    bones = {n: (tuple(Vector(h) * k), tuple(Vector(t) * k), p, d) for n, (h, t, p, d) in bones.items()}
    an = Anim(arm, bones, k)
    Ps = an.solve_sit(mesh, rump)
    info = {'idle': dict(frames=an.idle(Ps), speed=0.0)}
    if stage != 'sit':
        walk_offs = {('h', 'L'): 0.0, ('f', 'L'): 0.75, ('h', 'R'): 0.5, ('f', 'R'): 0.25}
        run_offs = {('h', 'L'): 0.0, ('h', 'R'): 0.06, ('f', 'L'): 0.5, ('f', 'R'): 0.56}
        f, v = an.gait('walk', stride=0.2, period=0.8, duty=0.66, lift=0.045, bob=0.006, offs=walk_offs, flex=0)
        info['walk'] = dict(frames=f, speed=v)
        f, v = an.gait('run', stride=0.4, period=0.5, duty=0.38, lift=0.06, bob=0.03, offs=run_offs, flex=6)
        info['run'] = dict(frames=f, speed=v)
        lift = mh.FLY_LIFT * mh.SIT_HEIGHT
        info['fly'] = dict(frames=an.fly(lift), speed=0.7)
    info['pet'] = dict(frames=an.pet(Ps), speed=0.0)
    info['pawL'] = dict(frames=an.paw(Ps, 'L'), speed=0.0)
    info['pawR'] = dict(frames=an.paw(Ps, 'R'), speed=0.0)
    T = max(an.hips_moves)
    Rmax = mh.bound(mesh, arm, T)
    mh.check(mesh, arm, info, Rmax)
    r3, rH = reach(mesh, arm, info)
    print('REACH 3차원', round(r3, 4), '수평', round(rH, 4), '상한', round(Rmax, 4))
    if r3 > Rmax + 1e-4:
        fail(f'실측 {r3} > 상한 {Rmax}')
    if prev:
        shots = mh.preview_actions(prev, arm, info)
        print('PREVIEW', len(shots))
    caps = touch_capsules(mesh, arm)
    coverage(mesh, arm, caps, info)
    if stage == 'sit':
        return
    # 앉은 키 다시 확인
    mh.use(arm, 'idle')
    bpy.context.scene.frame_set(0)
    sit = float(mh.verts_of(mesh)[:, 2].max())
    rest_v = coords(mesh)
    # 정면·좌우 검사(설계 24.8): 코끝이 머리 뼈 머리보다 앞(-Y), 왼쪽 앞발 x > 0, pawL에서 왼쪽 앞발이 올라감
    head = arm.data.bones['head'].head_local
    if not rest_v[:, 1].min() < head.y:
        fail('코끝이 머리보다 앞이 아닙니다')
    if not arm.data.bones['fFoot.L'].head_local.x > 0:
        fail('왼쪽 앞발이 +X가 아닙니다')
    mh.use(arm, 'pawL')
    bpy.context.scene.frame_set(FPS)
    zl, zr = arm.pose.bones['fFoot.L'].head.z, arm.pose.bones['fFoot.R'].head.z
    if not zl > zr + 0.05:
        fail(f'pawL에서 왼쪽 앞발이 충분히 올라가지 않습니다({zl:.3f} vs {zr:.3f})')
    reachH = min(Rmax, rH * 1.1)
    sane = lambda n: n.replace('.', '').replace(':', '').replace('/', '').replace('[', '').replace(']', '')
    # glTF 좌표(x, z, -y)로 바꿔 적는다(앱은 스킨 행렬로 옮김).
    g = lambda p: [round(p[0], 5), round(p[2], 5), round(-p[1], 5)]
    meta = {
        'sitHeight': round(sit, 4),
        'standLength': round(float(rest_v[:, 1].max() - rest_v[:, 1].min()), 4),
        'flyLift': round(mh.FLY_LIFT * mh.SIT_HEIGHT, 4),
        'rMax': round(Rmax, 4),
        'reachMeasured': round(r3, 4),
        'reachH': round(reachH, 4),
        'hipsMoveMax': round(T, 4),
        'clips': {a: {'frames': m['frames'], 'seconds': round(m['frames'] / FPS, 4), 'speed': round(m['speed'], 4)} for a, m in info.items()},
        'touch': [{'bone': sane(n), 'part': c['part'], 'a': g(c['a']), 'b': g(c['b']), 'r': round(c['r'], 5)} for n, c in caps.items()],
    }
    print('INFO', json.dumps({k: v for k, v in meta.items() if k != 'touch'}, ensure_ascii=False))
    arm.animation_data.action = None
    for b in arm.pose.bones:
        b.matrix_basis.identity()
    bpy.context.scene.frame_set(0)
    # 내보내기: 정지(선) 자세, 동작은 NLA 트랙 순서대로. 클립 순서는 prepare-model.mjs가 idle 먼저로 다시 맞춘다.
    bpy.ops.object.select_all(action='DESELECT')
    arm.select_set(True)
    mesh.select_set(True)
    path = os.path.join(out, 'herongi.glb')
    for old in (path, os.path.join(out, 'model.json')):
        if os.path.exists(old):
            os.remove(old)
    result = bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True, export_yup=True, export_animations=True,
                                       export_animation_mode='ACTIONS', export_force_sampling=True, export_def_bones=True,
                                       export_image_format='JPEG', export_jpeg_quality=88, export_influence_nb=4, export_tangents=False)
    if 'FINISHED' not in result or not os.path.exists(path) or os.path.getsize(path) == 0:
        fail(f'GLB 내보내기 실패: {result}')
    with open(path, 'rb') as fp:
        meta['glbSha256'] = hashlib.sha256(fp.read()).hexdigest()
    with open(os.path.join(out, 'model.json'), 'w', encoding='utf-8') as fp:
        json.dump(meta, fp, ensure_ascii=False, indent=2)
    print('OUT', path, os.path.getsize(path))


if __name__ == '__main__':
    main()
