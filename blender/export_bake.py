# Desk-area test (2026-11-14): keep every object's own textures (tiling photo materials, model textures) and bake ONLY
# the light, per vertex, separately from the colour.
#   - light that is baked: everything except the sun's direct light (sky through the window, bounces, monitor glow)
#     stored per corner as _GI (irradiance / pi for the surface normal) and _GD (dominant direction of that light,
#     world space) -> normal maps still shade under baked light (idea from "6:51 a room at dawn", gi.js)
#   - the sun's direct light (blind stripes) is drawn live in three.js with a shadow map (sharp at any distance)
#   - baked light = bake(all lights, direct+indirect) - bake(sun only, direct), both for the surface normal and for
#     the six world axes (camera-ray wrapper: the baked point is a white diffuse with the chosen normal, every other
#     ray sees the real materials, so bounces keep the right colours)
# Source: the room .blend given on the command line (read only, never saved). Output: web/public/data (or env PR_OUT)
# Run:  blender -b --factory-startup render_final.blend --python export_bake.py -- [--quick]
import bpy, bmesh, sys, os, json, math, time, re
import numpy as np
from mathutils import Vector

ARGS = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
QUICK = '--quick' in ARGS
ROOM_ALL = '--desk' not in ARGS          # default: the whole room
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.environ.get("PR_OUT") or (os.path.join(HERE, "..", "tmp", "quicktest") if "--testout" in ARGS else os.path.join(HERE, "..", "web", "public", "data"))
TMP = os.environ.get("PR_TMP") or os.path.join(HERE, "..", "tmp")
FRAME = 300                     # state "lowsun" = 西日（机）, the main light of the movie (EV 2.28)
MAXE = 0.025                    # longest edge on furniture / walls: light lives on vertices
S_BASE = 64 if QUICK else 768   # samples, light for the surface normal
S_AXIS = 32 if QUICK else 256   # samples, light for each world axis (only used as a ratio)
S_SUN = 16 if QUICK else 64     # samples, sun-only direct
os.makedirs(OUT, exist_ok=True); os.makedirs(TMP, exist_ok=True)
LOG = os.path.join(TMP, "export_bake.log")
T0 = time.time()


def log(*a):
    s = "%7.1fs " % (time.time() - T0) + " ".join(str(x) for x in a)
    print(s, flush=True)
    with open(LOG, "a", encoding="utf-8") as f:
        f.write(s + "\n")


sc = bpy.context.scene
sc.frame_set(FRAME)
log("frame", FRAME, "quick" if QUICK else "full")

# ---------------------------------------------------------------- GPU
sc.render.engine = "CYCLES"
prefs = bpy.context.preferences.addons["cycles"].preferences
prefs.compute_device_type = "OPTIX"; prefs.get_devices()
for dv in prefs.devices:
    dv.use = (dv.type == "OPTIX")
sc.cycles.device = "GPU"
sc.cycles.use_denoising = False


# ---------------------------------------------------------------- which objects
def renderable(o):
    if o.type not in ("MESH", "CURVE", "FONT") or o.hide_render or not o.visible_get():
        return False
    if o.users_collection and all(c.hide_render for c in o.users_collection):
        return False
    return True


def bbox(o):
    bb = [o.matrix_world @ Vector(c) for c in o.bound_box]
    mn = Vector([min(v[i] for v in bb) for i in range(3)]); mx = Vector([max(v[i] for v in bb) for i in range(3)])
    return mn, mx


def is_glass_mat(m):
    if not m or not m.use_nodes:
        return False
    if "glass" in m.name.lower():
        return True
    b = next((n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
    try:
        return b is not None and (not b.inputs["Transmission Weight"].is_linked) and b.inputs["Transmission Weight"].default_value > 0.5
    except KeyError:
        return False


picked = []
for o in bpy.data.objects:
    if not renderable(o):
        continue
    if o.name.startswith("EX_"):                         # what the window looks at (neighbour building, wires): 16k tris
        picked.append(o); continue
    mn, mx = bbox(o); c = (mn + mx) / 2
    inside_room = -0.4 < c.x < 2.7 and -0.4 < c.y < 3.5 and c.z < 3.0
    if not inside_room:
        continue
    if o.name.startswith("RM_"):                         # the whole room shell (walls, floor, ceiling, window, blinds)
        picked.append(o); continue
    if ROOM_ALL or (c.x > 1.0 and c.y > 0.9 and c.x < 2.36 and c.y < 3.15):   # whole room, or only the desk half (the chair centre is at x 1.23)
        picked.append(o)
log("picked", len(picked))

# ---------------------------------------------------------------- world-space copies, tessellated
coll = bpy.data.collections.new("DESK_WEB"); sc.collection.children.link(coll)
dg = bpy.context.evaluated_depsgraph_get()
copies = []          # (copy, original)
SHEETS = []
for o in picked:
    ev = o.evaluated_get(dg)
    try:
        me = bpy.data.meshes.new_from_object(ev, preserve_all_data_layers=False, depsgraph=dg)
    except RuntimeError:
        continue
    if me is None or len(me.polygons) == 0:
        continue
    me.transform(o.matrix_world)
    if o.matrix_world.determinant() < 0:
        me.flip_normals()
    if len(me.uv_layers):
        ra = next((l for l in me.uv_layers if l.active_render), me.uv_layers[0])
        for l in list(me.uv_layers):
            if l != ra:
                me.uv_layers.remove(l)
        me.uv_layers[0].name = "UVMap"
    tris = sum(len(p.vertices) - 2 for p in me.polygons)
    scan = o.name.endswith("_mesh") or tris > 6000
    if not scan:
        # light is stored per vertex: big faces need vertices (shadows of things resting on the desk, the wall corner)
        if me.has_custom_normals:
            me.free_normals_split() if hasattr(me, "free_normals_split") else None
            try:
                bpy.context.view_layer.objects.active = None
            except Exception:
                pass
        bm = bmesh.new(); bm.from_mesh(me)
        maxe = 0.25 if o.name.startswith("EX_") else MAXE      # outside, 10 m away: coarse is enough
        for it in range(9):
            long = [e for e in bm.edges if e.calc_length() > maxe]
            if not long:
                break
            bmesh.ops.subdivide_edges(bm, edges=long, cuts=1, use_grid_fill=True)
        bm.to_mesh(me); bm.free()
        try:
            if me.has_custom_normals:
                me.normals_split_custom_set([(0, 0, 0)] * len(me.loops))   # drop stale custom normals -> auto
        except Exception:
            pass
    # scans only when they are plants: the pothos leaves are open sheets whose backs baked black (doubling every
    # open Tripo model as well added millions of corners for nothing)
    if not o.name.startswith("EX_") and (not scan or re.search(r"pothos|plant|leaf|houseplant", o.name, re.I)):
        # sheets (papers, notes, tape) are one open surface seen from both sides. Light is baked for one side only:
        # the contact sheet's normal faced the wall and it baked black. Give every sheet a back copy, flipped,
        # each pushed 0.15 mm out along its own normal, so both sides carry their own light.
        bm = bmesh.new(); bm.from_mesh(me)
        nb = sum(1 for e in bm.edges if e.is_boundary)
        if bm.edges and nb > 0.15 * len(bm.edges):
            ret = bmesh.ops.duplicate(bm, geom=bm.faces[:] + bm.edges[:] + bm.verts[:])
            newf = [g for g in ret["geom"] if isinstance(g, bmesh.types.BMFace)]
            bmesh.ops.reverse_faces(bm, faces=newf)
            bm.normal_update()
            for v in bm.verts:
                v.co += v.normal * 0.00015
            bm.to_mesh(me)
            SHEETS.append(o.name)
        bm.free()
    ex = me.attributes.new("_EXT", "FLOAT", "CORNER")      # 1 = outside: keeps the sun in its bake (no live sun there)
    ex.data.foreach_set("value", np.full(len(me.loops), 1.0 if o.name.startswith("EX_") else 0.0, np.float32))
    n = bpy.data.objects.new("DW_" + o.name, me)
    coll.objects.link(n)
    copies.append((n, o))
    o.hide_render = True          # the copy takes its place for every bake


# ---------------------------------------------------------------- images projected by position -> real UVs
# The neighbour building's facades are image cards read with Geometry > Position (through Mapping / Vector Math).
# glTF only knows UVs: evaluate that projection per corner and write it into the UV map.
POSUV = {}      # material name -> image names read through the position projection


def _chain_fn(sock, depth=0):
    """function world positions (n,3) -> vectors (n,3) for the socket feeding an image's Vector, or None"""
    if not sock.is_linked or depth > 6:
        return None
    n = sock.links[0].from_node; out = sock.links[0].from_socket
    if n.type == "NEW_GEOMETRY" and out.name == "Position":
        return lambda P, M: P
    if n.type == "TEX_COORD" and out.name == "Object":
        return lambda P, M: (np.c_[P, np.ones(len(P))] @ np.array(M.inverted()).T)[:, :3]
    if n.type == "MAPPING" and n.vector_type == "POINT":
        f = _chain_fn(n.inputs["Vector"], depth + 1)
        if f is None:
            return None
        loc = np.array(n.inputs["Location"].default_value); rot = n.inputs["Rotation"].default_value; scl = np.array(n.inputs["Scale"].default_value)
        R = np.array(rot.to_matrix())
        return lambda P, M: (f(P, M) * scl) @ R.T + loc
    if n.type == "VECT_MATH":
        f = _chain_fn(n.inputs[0], depth + 1)
        if f is None:
            return None
        b = np.array(n.inputs[1].default_value); op = n.operation
        if op == "ADD": return lambda P, M: f(P, M) + b
        if op == "SUBTRACT": return lambda P, M: f(P, M) - b
        if op == "MULTIPLY": return lambda P, M: f(P, M) * b
        if op == "DIVIDE": return lambda P, M: f(P, M) / np.where(b == 0, 1, b)
        if op == "SCALE":
            k = n.inputs["Scale"].default_value; return lambda P, M: f(P, M) * k
    return None


def posuv_fn(m):
    if not m or not m.use_nodes:
        return None, None
    t = m.node_tree; b = next((n for n in t.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if b is None or not b.inputs["Base Color"].is_linked:
        return None, None
    img = b.inputs["Base Color"].links[0].from_node
    if img.type != "TEX_IMAGE" or not img.image:
        return None, None
    f = _chain_fn(img.inputs["Vector"])
    if f is None:
        return None, None
    names = {n.image.name for n in t.nodes if n.type == "TEX_IMAGE" and n.image and _chain_fn(n.inputs["Vector"]) is not None}
    return f, names


def posuv_box(m):
    b = next((n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
    img = b.inputs["Base Color"].links[0].from_node
    return img.projection == "BOX"


for c, o in copies:
    me = c.data
    if not len(me.uv_layers):
        me.uv_layers.new(name="UVMap")
    for i, s in enumerate(c.material_slots):
        f, names = posuv_fn(s.material)
        if f is None:
            continue
        POSUV[s.material.name] = names
        mi = np.empty(len(me.polygons), np.int32); me.polygons.foreach_get("material_index", mi)
        ls = np.empty(len(me.polygons), np.int32); me.polygons.foreach_get("loop_start", ls)
        lt = np.empty(len(me.polygons), np.int32); me.polygons.foreach_get("loop_total", lt)
        sel = np.concatenate([np.arange(a, a + n) for a, n, k in zip(ls, lt, mi) if k == i] or [np.zeros(0, np.int64)])
        if not len(sel):
            continue
        co = np.empty(len(me.vertices) * 3, np.float32); me.vertices.foreach_get("co", co); co = co.reshape(-1, 3)
        lv = np.empty(len(me.loops), np.int32); me.loops.foreach_get("vertex_index", lv)
        v = f(co[lv[sel]].astype(np.float64), o.matrix_world)
        uv = np.empty(len(me.loops) * 2, np.float32); me.uv_layers[0].data.foreach_get("uv", uv); uv = uv.reshape(-1, 2)
        if posuv_box(s.material):
            # BOX projection (the buildings): each face uses the two axes across its normal (Cycles svm_image box)
            pn = np.empty(len(me.polygons) * 3, np.float32); me.polygons.foreach_get("normal", pn); pn = pn.reshape(-1, 3)
            poly_of = np.repeat(np.arange(len(me.polygons)), lt)
            n = pn[poly_of[sel]]; a = np.abs(n).argmax(1); bu = np.empty((len(sel), 2))
            for ax, (ui, vi) in ((0, (1, 2)), (1, (0, 2)), (2, (0, 1))):
                k = a == ax
                sgn = np.where(n[k, ax] > 0, 1.0, -1.0) * (-1.0 if ax == 1 else 1.0)
                bu[k, 0] = v[k, ui] * sgn; bu[k, 1] = v[k, vi]
            uv[sel] = bu
        else:
            uv[sel] = v[:, :2]
        me.uv_layers[0].data.foreach_set("uv", uv.ravel())
log("position-projected materials", sorted(POSUV))
log("two-sided sheets", len(SHEETS), SHEETS[:12])

log("copies", len(copies), "verts", sum(len(c.data.vertices) for c, _ in copies), "corners", sum(len(c.data.loops) for c, _ in copies))

EXT_MATS = sorted({s.material.name for c, o in copies if o.name.startswith("EX_") for s in c.material_slots if s.material})
glass_objs = {c.name for c, _ in copies if c.material_slots and all(is_glass_mat(s.material) for s in c.material_slots if s.material)}
bake_objs = [c for c, _ in copies if c.name not in glass_objs]
LIMIT = int(ARGS[ARGS.index("--limit") + 1]) if "--limit" in ARGS else 0
if LIMIT:
    bake_objs = bake_objs[:LIMIT]
log("bake objects", len(bake_objs), "glass", len(glass_objs))
# Blender bakes every selected object in its own Cycles session (~3 s each before a single sample): 311 objects x 14
# bakes = hours. One joined object = one session per bake. Material slots survive the join.
glass_copies = [(c, o) for c, o in copies if c.name in glass_objs]
bpy.ops.object.select_all(action="DESELECT")
for c in bake_objs:
    c.select_set(True)
bpy.context.view_layer.objects.active = bake_objs[0]
bpy.ops.object.join()
joined = bpy.context.view_layer.objects.active
joined.name = "DW_desk"; joined.data.name = "DW_desk"
copies = glass_copies + [(joined, None)]
bake_objs = [joined]
log("joined", len(joined.data.vertices), "verts", len(joined.data.loops), "corners", len(joined.data.materials), "materials")


# ---------------------------------------------------------------- material wrappers
def out_node(nt):
    return next((n for n in nt.nodes if n.type == "OUTPUT_MATERIAL" and n.is_active_output), None) or \
        next((n for n in nt.nodes if n.type == "OUTPUT_MATERIAL"), None)


WRAPS = []


def wrap_all(normal, mode):
    """mode 'all': camera ray -> white diffuse(normal), other rays -> the real material (glass -> transparent)
       mode 'sun': camera ray -> white diffuse(normal), other rays -> black (glass -> transparent): nothing but the
                   sun's direct light can reach the baked point"""
    for m in bpy.data.materials:
        if not m.use_nodes or m.users == 0:
            continue
        nt = m.node_tree; out = out_node(nt)
        if out is None or not out.inputs["Surface"].is_linked:
            continue
        src = out.inputs["Surface"].links[0].from_socket
        new = []
        lp = nt.nodes.new("ShaderNodeLightPath"); mix = nt.nodes.new("ShaderNodeMixShader"); df = nt.nodes.new("ShaderNodeBsdfDiffuse")
        df.inputs["Color"].default_value = (1, 1, 1, 1); new += [lp, mix, df]
        if normal is not None:
            cx = nt.nodes.new("ShaderNodeCombineXYZ"); new.append(cx)
            for i in range(3):
                cx.inputs[i].default_value = normal[i]
            nt.links.new(cx.outputs[0], df.inputs["Normal"])
        if is_glass_mat(m):
            other = nt.nodes.new("ShaderNodeBsdfTransparent"); new.append(other); other_s = other.outputs[0]
        elif mode == "sun":
            other = nt.nodes.new("ShaderNodeBsdfDiffuse"); other.inputs["Color"].default_value = (0, 0, 0, 1); new.append(other); other_s = other.outputs[0]
        else:
            other_s = src
        nt.links.new(lp.outputs["Is Camera Ray"], mix.inputs[0])
        nt.links.new(other_s, mix.inputs[1]); nt.links.new(df.outputs[0], mix.inputs[2])
        nt.links.new(mix.outputs[0], out.inputs["Surface"])
        WRAPS.append((nt, out, src, new))


def unwrap_all():
    while WRAPS:
        nt, out, src, new = WRAPS.pop()
        nt.links.new(src, out.inputs["Surface"])
        for n in new:
            nt.nodes.remove(n)


# ---------------------------------------------------------------- baking to corners
for c in bake_objs:
    me = c.data
    for a in [a for a in me.color_attributes if a.name == "_BK"]:
        me.color_attributes.remove(a)
    ca = me.color_attributes.new("_BK", "FLOAT_COLOR", "CORNER")
    me.color_attributes.active_color = ca
sc.render.bake.target = "VERTEX_COLORS"
bpy.ops.object.select_all(action="DESELECT")
for c in bake_objs:
    c.select_set(True)
bpy.context.view_layer.objects.active = bake_objs[0]


def read_bk():
    out = {}
    for c in bake_objs:
        me = c.data; a = np.empty(len(me.loops) * 4, np.float32)
        me.color_attributes["_BK"].data.foreach_get("color", a)
        out[c.name] = a.reshape(-1, 4)[:, :3].copy()
    return out


def bake(passes, samples, normal, mode):
    sc.cycles.samples = samples
    wrap_all(normal, mode)
    try:
        t = time.time()
        bpy.ops.object.bake(type="DIFFUSE", pass_filter=set(passes), target="VERTEX_COLORS", use_clear=True)
        log("  bake", mode, normal, samples, "spp", "%.1fs" % (time.time() - t))
    finally:
        unwrap_all()
    return read_bk()


DIRS = [None, (1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, -1, 0), (0, 0, 1), (0, 0, -1)]
A, B = [], []
if LIMIT:
    t = time.time(); bake({"DIRECT", "INDIRECT"}, 16, None, "all"); log("LIMIT", LIMIT, "corners", sum(len(c.data.loops) for c in bake_objs), "%.1fs" % (time.time() - t)); sys.exit(0)
def sun_only(on):
    """world off and every lamp but the sun hidden (on=True), or back"""
    global _world, _hidden
    if on:
        _world = sc.world; sc.world = None; _hidden = []
        for l in bpy.data.objects:
            if l.type == "LIGHT" and l.name != "LT_sun" and not l.hide_render:
                l.hide_render = True; _hidden.append(l)
    else:
        sc.world = _world
        for l in _hidden:
            l.hide_render = False


def sun_info():
    sun = bpy.data.objects["LT_sun"]
    d = sun.matrix_world.to_3x3() @ Vector((0, 0, -1))
    strength = sun.data.energy if not sun.hide_render else 0.0
    col = list(sun.data.color)
    if sun.data.use_nodes and sun.data.node_tree:
        em = next((n for n in sun.data.node_tree.nodes if n.type == "EMISSION"), None)
        if em is not None:
            if not em.inputs["Strength"].is_linked:
                strength *= em.inputs["Strength"].default_value
            if not em.inputs["Color"].is_linked:
                cc = em.inputs["Color"].default_value; col = [col[i] * cc[i] for i in range(3)]
    return dict(dir=[d.x, d.z, -d.y], strength=strength, color=col, angle_deg=math.degrees(sun.data.angle))


def world_cam_strength():
    """strength of the HDRI the camera sees through the window (world node 背景.001 behind Is Camera Ray)"""
    w = sc.world
    if not w or not w.use_nodes:
        return 0.0
    bg = [n for n in w.node_tree.nodes if n.type == "BACKGROUND" and n.inputs["Color"].is_linked]
    return float(bg[0].inputs["Strength"].default_value) if bg else 0.0


# The movie's time-of-day states (web_bake_run.STATE_FRAME). The first one also gets the light direction bakes.
STATES = [("lowsun", 300), ("morning", 790), ("day", 615), ("evening", 668), ("night", 722)]
if "--states" in ARGS:
    keep = ARGS[ARGS.index("--states") + 1].split(",")
    STATES = [s for s in STATES if s[0] in keep]
SA_EXTRA = 64 if QUICK else 1024         # samples for the other states (512 left the daytime walls blotchy)
STATE_A, STATE_B, STATE_META = {}, {}, {}
for si, (st, fr) in enumerate(STATES):
    sc.frame_set(fr)
    si_sun = sun_info()
    STATE_META[st] = dict(frame=fr, sun=si_sun, ev=sc.view_settings.exposure, bgStrength=world_cam_strength())
    log("state", st, "frame", fr, "sun", round(si_sun["strength"], 3), "ev", sc.view_settings.exposure)
    dirs = DIRS if si == 0 else [None]
    a = [bake({"DIRECT", "INDIRECT"}, (S_BASE if d is None else S_AXIS) if si == 0 else SA_EXTRA, d, "all") for d in dirs]
    b = []
    if si_sun["strength"] > 1e-4:
        sun_only(True)
        b = [bake({"DIRECT"}, S_SUN, d, "sun") for d in dirs]
        sun_only(False)
    STATE_A[st], STATE_B[st] = a, b
A, B = STATE_A[STATES[0][0]], STATE_B[STATES[0][0]]
sc.frame_set(STATES[0][1])

# ---------------------------------------------------------------- one sample graph over every object (weld by position + normal)
log("smoothing")
keys = {}; P = []; N = []
cid = {}            # object -> array corner -> sample id
edges = []
for c in bake_objs:
    me = c.data
    nl = len(me.loops)
    co = np.empty(len(me.vertices) * 3, np.float32); me.vertices.foreach_get("co", co); co = co.reshape(-1, 3)
    lv = np.empty(nl, np.int32); me.loops.foreach_get("vertex_index", lv)
    try:
        cn = np.empty(nl * 3, np.float32); me.corner_normals.foreach_get("vector", cn); cn = cn.reshape(-1, 3)
    except AttributeError:
        me.calc_normals_split(); cn = np.empty(nl * 3, np.float32); me.loops.foreach_get("normal", cn); cn = cn.reshape(-1, 3)
    pk = np.round(co[lv] * 5000).astype(np.int64); nk = np.round(cn * 12).astype(np.int64)
    ids = np.empty(nl, np.int64)
    for i in range(nl):
        k = (pk[i, 0], pk[i, 1], pk[i, 2], nk[i, 0], nk[i, 1], nk[i, 2])
        j = keys.get(k)
        if j is None:
            j = len(P); keys[k] = j; P.append(co[lv[i]]); N.append(cn[i])
        ids[i] = j
    cid[c.name] = ids
    ls = np.empty(len(me.polygons), np.int32); me.polygons.foreach_get("loop_start", ls)
    lt = np.empty(len(me.polygons), np.int32); me.polygons.foreach_get("loop_total", lt)
    for s, t in zip(ls, lt):
        for k in range(t):
            a, b = ids[s + k], ids[s + (k + 1) % t]
            if a != b:
                edges.append((a, b))
NS = len(P); N = np.array(N, np.float32); E = np.unique(np.sort(np.array(edges, np.int64), axis=1), axis=0)
log("samples", NS, "edges", len(E))


def gather(bakes):
    """corner bakes -> per-sample mean"""
    acc = np.zeros((NS, 3), np.float64); cnt = np.zeros(NS, np.float64)
    for c in bake_objs:
        np.add.at(acc, cid[c.name], bakes[c.name]); np.add.at(cnt, cid[c.name], 1)
    return (acc / np.maximum(cnt, 1)[:, None]).astype(np.float32)


def smooth(X, iters):
    ea, eb = E[:, 0], E[:, 1]
    ok = (N[ea] * N[eb]).sum(1) > 0.9
    ea, eb = ea[ok], eb[ok]
    for _ in range(iters):
        L = X @ np.array([0.2126, 0.7152, 0.0722], np.float32)
        dl = (L[ea] - L[eb]) / (0.3 * (L[ea] + L[eb]) * 0.5 + 1e-4)
        w = 1 / (1 + dl * dl)
        acc = np.zeros_like(X); ws = np.zeros(NS, np.float32)
        np.add.at(acc, ea, w[:, None] * X[eb]); np.add.at(acc, eb, w[:, None] * X[ea])
        np.add.at(ws, ea, w); np.add.at(ws, eb, w)
        selfw = np.maximum(1, ws * 0.6)
        X = (X * selfw[:, None] + acc) / (selfw + ws)[:, None]
    return X


LW = np.array([0.2126, 0.7152, 0.0722], np.float32)
ex_c = np.empty(len(joined.data.loops), np.float32); joined.data.attributes["_EXT"].data.foreach_get("value", ex_c)
EXT = gather({joined.name: np.repeat(ex_c[:, None], 3, 1)})[:, 0] > 0.5
G = []                                        # light without the sun's direct part, per direction (outside: with it)
for a, b in zip(A, B):
    ga, gb = gather(a), gather(b)
    gb[EXT] = 0
    G.append(np.maximum(ga - gb, 0))
np.savez_compressed(os.path.join(TMP, "bake_raw.npz"), G=np.array(G, np.float16), N=N, EXT=EXT)
GI = smooth(G[0], 3)
ax = [smooth(g, 4) @ LW for g in G[1:]]
D = np.stack([ax[0] - ax[1], ax[2] - ax[3], ax[4] - ax[5]], 1)
D /= np.maximum(np.linalg.norm(D, axis=1, keepdims=True), 1e-8)
# the direction must leave the surface: an axis bake whose hemisphere lies behind a wall can see the wall's outside
# (first test: random black blots where the direction pointed into the surface)
dn = (D * N).sum(1, keepdims=True)
D = D + np.maximum(0, 0.25 - dn) * N
D /= np.maximum(np.linalg.norm(D, axis=1, keepdims=True), 1e-8)
log("GI mean", GI.mean(0), "p99", np.percentile(GI @ LW, 99))
# the other states: light for the surface normal only (the direction of the first state is reused)
GI_STATE = {STATES[0][0]: GI}
for st, fr in STATES[1:]:
    ga = gather(STATE_A[st][0])
    if STATE_B[st]:
        gb = gather(STATE_B[st][0]); gb[EXT] = 0; ga = np.maximum(ga - gb, 0)
    GI_STATE[st] = smooth(ga, 5)
    log("GI", st, "mean", GI_STATE[st].mean(0))
# stored as cube roots: the darks keep their steps when Draco quantizes the attribute (the viewer cubes it back)
ENC = lambda x: np.cbrt(np.maximum(x, 0)).astype(np.float32)

# ---------------------------------------------------------------- write the attributes back to the corners
for c in bake_objs:
    me = c.data; ids = cid[c.name]
    attrs = [("_GI", ENC(GI[ids])), ("_GD", D[ids])] + [("_GI_" + st.upper(), ENC(GI_STATE[st][ids])) for st, _ in STATES[1:]]
    for nm, arr in attrs:
        if nm in me.attributes:
            me.attributes.remove(me.attributes[nm])
        at = me.attributes.new(nm, "FLOAT_VECTOR", "CORNER"); at.data.foreach_set("vector", arr.ravel())
    me.color_attributes.remove(me.color_attributes["_BK"])
for c, _ in copies:                                  # glass: no light of its own
    if c.name in glass_objs:
        me = c.data
        for nm in ["_GI", "_GD"] + ["_GI_" + st.upper() for st, _ in STATES[1:]]:
            at = me.attributes.new(nm, "FLOAT_VECTOR", "CORNER"); at.data.foreach_set("vector", np.zeros(len(me.loops) * 3, np.float32))


# ---------------------------------------------------------------- clean export materials (the original images, no atlas)
def uv_driven(img_node):
    """True if the image is read with the mesh UVs (directly or through a Mapping), not by position / object coords"""
    v = img_node.inputs["Vector"]
    if not v.is_linked:
        return True, None
    n = v.links[0].from_node
    mapping = None
    if n.type == "MAPPING":
        mapping = n
        if not n.inputs["Vector"].is_linked:
            return True, mapping
        n = n.inputs["Vector"].links[0].from_node; s = mapping.inputs["Vector"].links[0].from_socket
        return (n.type == "UVMAP" or (n.type == "TEX_COORD" and s.name == "UV")), mapping
    s = v.links[0].from_socket
    return (n.type == "UVMAP" or (n.type == "TEX_COORD" and s.name == "UV")), None


def feeds(node, target_socket, depth=8):
    """does `node` reach `target_socket` going downstream?"""
    stack = [(node, 0)]
    seen = set()
    while stack:
        n, d = stack.pop()
        if (n.name, d) in seen or d > depth:
            continue
        seen.add((n.name, d))
        for o in n.outputs:
            for l in o.links:
                if l.to_socket == target_socket:
                    return True
                stack.append((l.to_node, d + 1))
    return False


def const_color(sock, depth=0):
    if not sock.is_linked:
        v = sock.default_value
        return tuple(v[:3]) if hasattr(v, "__len__") else (v, v, v)
    if depth > 6:
        return None
    n = sock.links[0].from_node
    if n.type == "RGB":
        return tuple(n.outputs[0].default_value[:3])
    if n.type == "VALUE":
        v = n.outputs[0].default_value; return (v, v, v)
    if n.type in ("MIX", "MIX_RGB"):
        cands = [i for i in n.inputs if i.type == "RGBA" and i.enabled]
        for i in cands:                          # the colour branch that is a constant (the other one is AO / grime)
            if not i.is_linked:
                continue
            r = const_color(i, depth + 1)
            if r is not None:
                return r
        for i in cands:
            if not i.is_linked:
                return tuple(i.default_value[:3])
    for i in n.inputs:
        if i.is_linked:
            r = const_color(i, depth + 1)
            if r is not None:
                return r
    return None


def mean_img(img, ch):
    sm = img.copy(); sm.scale(32, 32)
    a = np.empty(32 * 32 * 4, np.float32); sm.pixels.foreach_get(a); bpy.data.images.remove(sm)
    return float(a.reshape(-1, 4)[:, ch].mean())


SCALED = {}


def sized(img, maxw):
    """the image, or a downscaled copy (model textures are 4096: far more than a mug needs on screen)"""
    if img.size[0] <= maxw:
        return img
    k = (img.name, maxw)
    if k not in SCALED:
        # a NEW generated image holding the scaled pixels: a scaled .copy() keeps the file path and the glTF exporter
        # re-read the full-size file from disk (the first test shipped every 4096 / 2048 map at full size)
        w = maxw; h = max(1, int(img.size[1] * maxw / img.size[0]))
        tmp = img.copy(); tmp.scale(w, h)
        px = np.empty(w * h * 4, np.float32); tmp.pixels.foreach_get(px)
        c = bpy.data.images.new(img.name + "_%d" % maxw, w, h, alpha=True, float_buffer=False)
        c.colorspace_settings.name = img.colorspace_settings.name
        c.pixels.foreach_set(px); c.update(); c.pack()
        bpy.data.images.remove(tmp)
        SCALED[k] = c
    return SCALED[k]


MATINFO = {}
# colour maps kept at 2048 for big / close things, 1024 for small props; detail maps (normal, roughness) at 1024
import re
BIGRE = re.compile(r"walnut|stucco|office_chair|keyboard|monitor|editor|Facade|balcony|corridor|wood|oak|floor|door|ceiling|desk|microphone|lamp|camera|interface|notebook|contact|storyboard|M_wall|M_rug", re.I)


def export_material(m):
    nm = "X:" + m.name
    if nm in bpy.data.materials:
        return bpy.data.materials[nm]
    x = bpy.data.materials.new(nm); x.use_nodes = True
    nt = x.node_tree; xb = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED")
    info = dict(src=m.name, glass=is_glass_mat(m))
    if not m.use_nodes:
        MATINFO[m.name] = info; return x
    t = m.node_tree; b = next((n for n in t.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if b is None:
        # emission-only or diffuse materials (the monitor screen)
        em = next((n for n in t.nodes if n.type == "EMISSION"), None)
        img = next((n for n in t.nodes if n.type == "TEX_IMAGE" and n.image), None)
        if em is not None:
            info["emit"] = float(em.inputs["Strength"].default_value)
            xb.inputs["Base Color"].default_value = (0, 0, 0, 1)
            if img:
                ti = nt.nodes.new("ShaderNodeTexImage"); ti.image = sized(img.image, 2048)
                nt.links.new(ti.outputs[0], xb.inputs["Emission Color"])
            xb.inputs["Emission Strength"].default_value = info["emit"]
        MATINFO[m.name] = info; return x
    imgs = [n for n in t.nodes if n.type == "TEX_IMAGE" and n.image]
    if m.name in POSUV:            # projection already written into the UVs
        uvimgs = [(n, True, None) if n.image.name in POSUV[m.name] else (n,) + uv_driven(n) for n in imgs]
    else:
        uvimgs = [(n,) + uv_driven(n) for n in imgs]
    uvimgs = [(n, mp) for n, ok, mp in uvimgs if ok]
    model = m.name.startswith("tripo_material")
    base = rough = normal = rm = emis = None; mapping = None
    for n, mp in uvimgs:
        low = n.image.name.lower(); cs = n.image.colorspace_settings.name
        if feeds(n, b.inputs["Emission Color"]) and not feeds(n, b.inputs["Base Color"]):
            emis = (n, mp)                      # the monitor's picture
        elif cs == "sRGB" and feeds(n, b.inputs["Base Color"]) and "nor" not in low:
            # colour first: the pothos leaf colour also drives a bump (ramp -> Bump.Height -> Normal) and had been
            # taken for the normal map (grey leaves)
            base = base or (n, mp)
        elif (feeds(n, b.inputs["Normal"]) and cs != "sRGB") or "nor" in low:
            normal = (n, mp)
        elif "_rm" in low or low.endswith("rm.jpg") or ("_rm." in low):
            rm = (n, mp)
        elif feeds(n, b.inputs["Roughness"]) and cs != "sRGB":
            rough = (n, mp)
        elif feeds(n, b.inputs["Base Color"]) or cs == "sRGB":
            base = base or (n, mp)
        mapping = mapping or mp
    def tex(n_mp, maxw, cs):
        ti = nt.nodes.new("ShaderNodeTexImage"); ti.image = sized(n_mp[0].image, maxw)
        ti.image.colorspace_settings.name = cs
        if n_mp[1] is not None:
            mpn = nt.nodes.new("ShaderNodeMapping")
            for k in ("Location", "Rotation", "Scale"):
                mpn.inputs[k].default_value = n_mp[1].inputs[k].default_value
            nt.links.new(mpn.outputs[0], ti.inputs["Vector"])
        return ti
    if emis:
        ti = tex(emis, 2880, "sRGB"); nt.links.new(ti.outputs[0], xb.inputs["Emission Color"])
        info["emit"] = float(b.inputs["Emission Strength"].default_value); xb.inputs["Emission Strength"].default_value = info["emit"]
        info["emitImage"] = emis[0].image.name
    if base:
        ti = tex(base, 2048 if BIGRE.search(m.name + " " + base[0].image.name) else 1024, "sRGB"); nt.links.new(ti.outputs[0], xb.inputs["Base Color"])
        info["base"] = base[0].image.name
        # a constant colour multiplied onto the photo (the beige of the wall paint, the walnut's tone)
        for l in base[0].outputs["Color"].links:
            mx = l.to_node
            if mx.type in ("MIX", "MIX_RGB") and getattr(mx, "blend_type", "") == "MULTIPLY" and not mx.inputs[0].is_linked and mx.inputs[0].default_value > 0.99:
                other = [i for i in mx.inputs if i.type == "RGBA" and i.enabled and i != l.to_socket]
                if other and not other[0].is_linked:
                    info["tint"] = [round(v, 4) for v in other[0].default_value[:3]]
    else:
        cc = const_color(b.inputs["Base Color"]) or (0.5, 0.5, 0.5)
        xb.inputs["Base Color"].default_value = (cc[0], cc[1], cc[2], 1); info["color"] = [round(v, 4) for v in cc]
    if rm:
        ti = tex(rm, 1024, "Non-Color"); sp = nt.nodes.new("ShaderNodeSeparateColor")
        nt.links.new(ti.outputs[0], sp.inputs[0]); nt.links.new(sp.outputs["Green"], xb.inputs["Roughness"]); nt.links.new(sp.outputs["Blue"], xb.inputs["Metallic"])
        info["rm"] = rm[0].image.name
    else:
        if rough:
            ti = tex(rough, 1024, "Non-Color"); nt.links.new(ti.outputs[0], xb.inputs["Roughness"]); info["rough"] = rough[0].image.name
        else:
            r = b.inputs["Roughness"]
            rv = r.default_value if not r.is_linked else 0.55
            if r.is_linked:      # noise / grime driven: its average (a value node or a map range somewhere upstream)
                mr = next((n for n in t.nodes if n.type == "MAP_RANGE" and feeds(n, r)), None)
                if mr is not None:
                    rv = 0.5 * (mr.inputs["To Min"].default_value + mr.inputs["To Max"].default_value)
            xb.inputs["Roughness"].default_value = float(rv); info["roughV"] = round(float(rv), 3)
        mt = b.inputs["Metallic"]
        xb.inputs["Metallic"].default_value = float(mt.default_value) if not mt.is_linked else 0.0
        info["metal"] = round(xb.inputs["Metallic"].default_value, 3)
    if normal:
        ti = tex(normal, 1024, "Non-Color"); nmn = nt.nodes.new("ShaderNodeNormalMap")
        src_nm = next((n for n in t.nodes if n.type == "NORMAL_MAP"), None)
        if src_nm is not None:
            nmn.inputs["Strength"].default_value = src_nm.inputs["Strength"].default_value
        nt.links.new(ti.outputs[0], nmn.inputs["Color"]); nt.links.new(nmn.outputs[0], xb.inputs["Normal"])
        info["normal"] = normal[0].image.name
    for k in ("Sheen Weight", "Coat Weight", "Alpha"):
        try:
            if not b.inputs[k].is_linked:
                xb.inputs[k].default_value = b.inputs[k].default_value
        except KeyError:
            pass
    info["glass"] = is_glass_mat(m)
    if info["glass"]:
        xb.inputs["Transmission Weight"].default_value = 1.0; xb.inputs["Roughness"].default_value = 0.03
    MATINFO[m.name] = info
    return x


for c, _ in copies:
    for s in c.material_slots:
        if s.material:
            s.link = "OBJECT" if False else s.link
    me = c.data
    for i, m in enumerate(me.materials):
        if m is not None:
            me.materials[i] = export_material(m)
log("materials", len(MATINFO))

# ---------------------------------------------------------------- sun for the live light (three.js: x, z, -y)
sun = bpy.data.objects["LT_sun"]
d = sun.matrix_world.to_3x3() @ Vector((0, 0, -1))
strength = sun.data.energy
col = list(sun.data.color)
if sun.data.use_nodes and sun.data.node_tree:
    em = next((n for n in sun.data.node_tree.nodes if n.type == "EMISSION"), None)
    if em is not None:
        if not em.inputs["Strength"].is_linked:
            strength *= em.inputs["Strength"].default_value
        if not em.inputs["Color"].is_linked:
            cc = em.inputs["Color"].default_value; col = [col[i] * cc[i] for i in range(3)]
# emission per state (the lamps, LEDs and the monitor are keyed per time of day)
for st, fr in STATES:
    sc.frame_set(fr)
    em = {}
    for src in MATINFO:
        m = bpy.data.materials.get(src)
        if not m or not m.use_nodes:
            continue
        for n in m.node_tree.nodes:
            if n.type == "BSDF_PRINCIPLED" and (n.inputs["Emission Color"].is_linked or max(n.inputs["Emission Color"].default_value[:3]) > 0):
                s_ = float(n.inputs["Emission Strength"].default_value)
                if s_ > 0:
                    em[src] = [round(s_, 4)] + [round(v, 4) for v in n.inputs["Emission Color"].default_value[:3]]
            elif n.type == "EMISSION":
                em[src] = [round(float(n.inputs["Strength"].default_value), 4)] + [round(v, 4) for v in n.inputs["Color"].default_value[:3]]
    STATE_META[st]["emit"] = em
sc.frame_set(STATES[0][1])
meta = dict(frame=FRAME, sun=dict(dir=[d.x, d.z, -d.y], strength=strength, color=col, angle_deg=math.degrees(sun.data.angle)),
            ev=sc.view_settings.exposure, materials=MATINFO, samples=dict(base=S_BASE, axis=S_AXIS, sun=S_SUN, extra=SA_EXTRA),
            counts=dict(objects=len(picked), samples=NS), ext_materials=EXT_MATS,
            states=[dict(name=st, **STATE_META[st]) for st, _ in STATES], giEncoding="cbrt")
json.dump(meta, open(os.path.join(OUT, "meta.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
log("sun", meta["sun"])

# ---------------------------------------------------------------- GLB
bpy.ops.object.select_all(action="DESELECT")
for c, _ in copies:
    c.select_set(True)
bpy.context.view_layer.objects.active = copies[0][0]
kw = dict(filepath=os.path.join(OUT, "desk_raw.glb"), export_format="GLB", use_selection=True, export_attributes=True,
          export_materials="EXPORT", export_image_format="WEBP", export_image_quality=90, export_yup=True,
          export_apply=False, export_animations=False, export_skins=False, export_morph=False, export_lights=False,
          export_cameras=False, export_normals=True, export_texcoords=True, export_tangents=False)
try:
    bpy.ops.export_scene.gltf(export_vertex_color="NONE", **kw)
except TypeError:
    bpy.ops.export_scene.gltf(**kw)
log("glb", os.path.getsize(kw["filepath"]) / 1e6, "MB")
log("DONE")
