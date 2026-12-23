"""Cuts one right hand out of the MakeHuman body: src/renderer/src/assets/hand.bin and its two skins.

Only needed to change the hand; the results are kept with the source. Takes a
folder with these files, all CC0 (public domain):
  base.obj, default.mhskel, default_weights.mhw   github.com/makehumancommunity/makehuman
  young_lightskinned_male_diffuse.png, young_darkskinned_male_diffuse.png   its asset pack
"""
import json
import struct
import sys
from collections import defaultdict
from pathlib import Path

import cv2
import numpy as np

source = Path(sys.argv[1])
target = Path(__file__).parent.parent / 'src/renderer/src/assets'
rig = json.loads((source / 'default.mhskel').read_text())
weights = json.loads((source / 'default_weights.mhw').read_text())['weights']

# ---- The body --------------------------------------------------------------------
points, spots, faces, group = [], [], [], ''
for line in (source / 'base.obj').read_text().splitlines():
    kind, *rest = line.split() or ['']
    if kind == 'v':
        points.append([float(x) for x in rest[:3]])
    elif kind == 'vt':
        spots.append([float(x) for x in rest[:2]])
    elif kind == 'g':
        group = rest[0]
    elif kind == 'f' and group == 'body':
        faces.append([tuple(int(x) - 1 for x in one.split('/')[:2]) for one in rest])
points, spots = np.array(points), np.array(spots)

# ---- Which bone moves what: the palm is one piece, then three for each finger ------
FINGERS = [f'finger{f}-{part}.R' for f in range(1, 6) for part in range(1, 4)]
BONES = ['wrist.R', *FINGERS, 'arm']
owner = {name: i for i, name in enumerate(BONES)}
for i in range(1, 5):
    owner[f'metacarpal{i}.R'] = 0
owner['lowerarm02.R'] = owner['lowerarm01.R'] = len(BONES) - 1
pull = np.zeros((len(points), len(BONES)))
for name, pairs in weights.items():
    if name in owner:
        for i, much in pairs:
            pull[i, owner[name]] += much
elbow = {i for name, pairs in weights.items() if name.startswith('upperarm') and name.endswith('.R') for i, _ in pairs}
mine = {i for i in np.flatnonzero(pull.sum(1) > 0.5) if i not in elbow}
faces = [f for f in faces if all(i in mine for i, _ in f)]

# ---- Turned so that the fingers point up and the back of the hand faces you --------
joint = lambda name, end='head': points[rig['joints'][f'{name}____{end}']].mean(0)
wrist = joint('wrist.R')
knuckles = [joint(f'finger{f}-1.R') for f in range(2, 6)]
up = np.mean(knuckles, 0) - wrist
unit = np.linalg.norm(knuckles[1] - wrist)
up /= np.linalg.norm(up)
side = knuckles[3] - knuckles[0]
side -= up * side.dot(up)
side /= np.linalg.norm(side)
turn = np.array([side, up, np.cross(side, up)])
place = lambda p: (np.asarray(p) - wrist) @ turn.T / unit
joints = [place(joint(name)) for name in BONES[:-1]] + [place(wrist)]
tips = [place(joint(f'finger{f}-3.R', 'tail')) for f in range(1, 6)]
# Just enough arm to go into the sleeve.
faces = [f for f in faces if all(place(points[i])[1] > -0.42 for i, _ in f)]

# ---- Once smoother (Catmull-Clark), carrying the skin's place and the bones along ---
names = sorted({i for f in faces for i, _ in f})
where = {name: i for i, name in enumerate(names)}
P = np.hstack([place(points[names]), pull[names]])
quads = [[where[i] for i, _ in f] for f in faces]
marks = [[spots[t] for _, t in f] for f in faces]
centre = np.array([P[q].mean(0) for q in quads])
edges = defaultdict(list)
for n, q in enumerate(quads):
    for a, b in zip(q, q[1:] + q[:1]):
        edges[min(a, b), max(a, b)].append(n)
number = {e: len(P) + i for i, e in enumerate(edges)}
halves = np.array([(P[a] + P[b] + centre[n].sum(0)) / 4 if len(n) == 2 else (P[a] + P[b]) / 2 for (a, b), n in edges.items()])
around, rim, beside = defaultdict(list), defaultdict(list), defaultdict(list)
for n, q in enumerate(quads):
    for i in q:
        around[i].append(n)
for (a, b), n in edges.items():
    for one, other in ((a, b), (b, a)):
        beside[one].append((P[one] + P[other]) / 2)
        if len(n) == 1:
            rim[one].append(P[other])
moved = P.copy()
for i in range(len(P)):
    if rim[i]:
        moved[i] = P[i] * 0.75 + np.mean(rim[i], 0) * 0.25
    else:
        n = len(around[i])
        moved[i] = (centre[around[i]].mean(0) + 2 * np.mean(beside[i], 0) + (n - 3) * P[i]) / n
allp = np.vstack([moved, halves, centre])
first = len(P) + len(halves)
small, small_marks = [], []
for n, (q, m) in enumerate(zip(quads, marks)):
    middle, count = np.mean(m, 0), len(q)
    for k in range(count):
        a, b, z = q[k], q[(k + 1) % count], q[k - 1]
        small.append([a, number[min(a, b), max(a, b)], first + n, number[min(a, z), max(a, z)]])
        small_marks.append([m[k], (m[k] + m[(k + 1) % count]) / 2, middle, (m[k] + m[k - 1]) / 2])

# ---- The skin: only the hand's patch, and a plain spot for the arm in the sleeve -----
X, Y, SIDE, OUT = 725, 1626, 422, 1024
def spot(uv):
    x, y = uv[0] * 2048 - X, (1 - uv[1]) * 2048 - Y
    return (x / SIDE, y / SIDE) if 0 <= x <= SIDE and 0 <= y <= SIDE else (0.62, 0.12)
back = None
for name, to in (('young_lightskinned_male_diffuse.png', 'skin-light.jpg'), ('young_darkskinned_male_diffuse.png', 'skin-dark.jpg')):
    skin = cv2.imread(str(source / name))[Y:Y + SIDE, X:X + SIDE]
    # Nothing but hand: whatever else lies in this corner becomes plain skin.
    used = np.zeros((SIDE, SIDE), np.uint8)
    for m in small_marks:
        s = [spot(uv) for uv in m]
        if (0.62, 0.12) not in s:
            cv2.fillPoly(used, [np.array([[x * SIDE, y * SIDE] for x, y in s], np.int32)], 255)
    used = cv2.dilate(used, np.ones((9, 9)))
    plain = np.median(skin[int(SIDE * .48):int(SIDE * .6), int(SIDE * .56):int(SIDE * .7)].reshape(-1, 3), 0)
    skin = np.where(used[:, :, None] > 0, skin, plain).astype(np.uint8)
    print(to, 'back of the hand, rgb', plain[::-1])
    cv2.imwrite(str(target / to), cv2.resize(skin, (OUT, OUT), interpolation=cv2.INTER_LANCZOS4), [1, 88])

# ---- Written down ---------------------------------------------------------------------
corners, order, index = {}, [], []
for q, m in zip(small, small_marks):
    ids = []
    for i, uv in zip(q, m):
        key = (i, *np.round(spot(uv), 5))
        if key not in corners:
            corners[key] = len(order)
            order.append(key)
        ids.append(corners[key])
    index += [ids[0], ids[1], ids[2], ids[0], ids[2], ids[3]]
normal = np.zeros((len(allp), 3))
for q in small:
    normal[q] += np.cross(allp[q[2], :3] - allp[q[0], :3], allp[q[3], :3] - allp[q[1], :3])
normal /= np.linalg.norm(normal, axis=1, keepdims=True)
ids = [k[0] for k in order]
strong = np.argsort(-allp[ids, 3:], axis=1)[:, :4]
much = np.take_along_axis(allp[ids, 3:], strong, 1)
much = np.round(much / much.sum(1, keepdims=True) * 255)
much[:, 0] += 255 - much.sum(1)
head = json.dumps({'corners': len(order), 'index': len(index), 'joints': np.round(joints, 4).tolist(), 'tips': np.round(tips, 4).tolist()}).encode()
head += b' ' * (-len(head) % 4)
(target / 'hand.bin').write_bytes(
    struct.pack('<I', len(head)) + head
    + allp[ids, :3].astype('<f4').tobytes() + normal[ids].astype('<f4').tobytes()
    + np.array([k[1:] for k in order]).astype('<f4').tobytes()
    + strong.astype(np.uint8).tobytes() + much.astype(np.uint8).tobytes() + np.array(index).astype('<u2').tobytes())
print(len(order), 'corners', len(index) // 3, 'triangles', (target / 'hand.bin').stat().st_size, 'bytes')
print('thumb', np.round(joints[1], 2), 'middle finger', np.round(joints[7], 2), 'tips', np.round(tips, 2).tolist())
