# Cycles reference stills of the test views (same camera as the web viewers), frame 300 = 西日（机）
import bpy, sys, math, os
from mathutils import Vector
ARGS = sys.argv[sys.argv.index('--') + 1:]
OUT = os.environ.get("PR_CAP") or os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tmp", "cap")
VIEWS = { 'desk': ([0.9, 1.5, -1.0], [2.0, 0.9, -2.3], 55), 'deskclose': ([1.45, 1.35, -2.2], [2.2, 0.75, -2.65], 45), 'macro': ([1.5, 1.02, -2.1], [1.98, 0.74, -2.5], 40), 'window': ([1.15, 1.4, -2.0], [1.15, 1.45, -3.2], 60), 'wall': ([1.6, 1.3, -1.7], [2.3, 1.25, -1.65], 50), 'shelf': ([1.5, 1.45, -1.6], [0.0, 1.0, -1.4], 55), 'door': ([1.1, 1.5, -2.2], [1.1, 1.0, 0.0], 60), 'close': ([1.68, 1.02, -2.28], [2.05, 0.74, -2.52], 45), 'printer': ([0.85, 1.1, -2.25], [0.18, 0.66, -2.84], 40) }
names = ARGS[0].split(',') if ARGS else list(VIEWS)
spp = int(ARGS[1]) if len(ARGS) > 1 else 256
sc = bpy.context.scene; FR = int(os.environ.get("TRUTH_FRAME", "300")); sc.frame_set(FR)
prefs = bpy.context.preferences.addons["cycles"].preferences
prefs.compute_device_type = "OPTIX"; prefs.get_devices()
for dv in prefs.devices: dv.use = (dv.type == "OPTIX")
sc.render.engine = "CYCLES"; sc.cycles.device = "GPU"; sc.cycles.samples = spp; sc.cycles.use_denoising = True
sc.render.resolution_x, sc.render.resolution_y, sc.render.resolution_percentage = 1920, 1080, 100
sc.render.use_compositing = False; sc.render.use_sequencer = False
sc.render.image_settings.file_format = 'PNG'
cd = bpy.data.cameras.new("TRUTH"); cam = bpy.data.objects.new("TRUTH", cd); sc.collection.objects.link(cam); sc.camera = cam
cd.sensor_fit = 'VERTICAL'; cd.clip_start = 0.02; cd.clip_end = 100
t2b = lambda v: Vector((v[0], -v[2], v[1]))
for n in names:
    p, t, fov = VIEWS[n]
    cam.location = t2b(p); d = t2b(t) - t2b(p)
    cam.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()
    cd.angle_y = math.radians(fov)
    sc.render.filepath = os.path.join(OUT, ("truth_%s.png" % n if FR == 300 else "truth_%s_f%d.png" % (n, FR)))
    bpy.ops.render.render(write_still=True)
    print("RENDERED", n)
