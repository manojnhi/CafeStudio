# BG Remover Server - runs on your PC (127.0.0.1:5005)
# Passport Photo Tool sends the photo here; the background-removed PNG goes back.
# Photo never leaves your PC.
#
# Run:   python bg_server.py                (default: isnet-general-use, light and fast)
#        python bg_server.py birefnet-portrait  (best quality but VERY heavy - needs 8GB+ RAM)
#        python bg_server.py u2net               (older model)
#
# Tuning (optional, via environment variables or edit below):
#   ERODE   = fringe hatane ke liye edge andar khinchna (default 3; peela/red bacha ho to 5)
#   FEATHER = edge softness (default 1.2)
#   MATTING = 1 on / 0 off (default OFF = fast; ON karne par baal behtar par bahut slow)
import sys
import socket

# ---- first check: if the server is already running, do not load the model again ----
_s = socket.socket()
_s.settimeout(1)
if _s.connect_ex(("127.0.0.1", 5005)) == 0:
    print("Server already running on port 5005. Is window ko band kar dijiye.")
    sys.exit(0)
_s.close()

import io
import os
import numpy as np
from flask import Flask, request, Response, send_file
from flask_cors import CORS
from PIL import Image, ImageFilter, ImageOps

# ======================= OFFLINE MODE (same WiFi, no internet) =======================
# The phone opens  http://<this PC's WiFi address>:5006/send  (from the QR), sends photos / documents straight to
# this PC over the local network, and the tools (Passport Photo Tool / WhatsApp Print) pick them up from here.
# Needs NO internet. Starts first, so it is ready even while the background-removal model is still loading.
#   - public part (phone):   /ping  /send  /upload      (upload needs the secret token from the QR)
#   - local part (this PC):  /lan-info  /inbox          (only answers requests coming from 127.0.0.1)
import json
import re
import time
import hmac
import secrets
import threading
import logging
from urllib.parse import unquote

LAN_PORT = 5006
SERVER_VER = "2026-12-10-lan3"   # phone page shows nothing; PC window + /lan-info show this so an old running copy is easy to spot
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
TOKEN_FILE = os.path.join(BASE_DIR, "offline-token.txt")
VENDOR_DIR = os.path.join(BASE_DIR, "vendor")   # offline copies of pdf.js, jsQR, heic2any (see Download_Offline_Files.bat)
SENDER_NAMES = ("index.html", "sender.html", "Whatsapp_Print_and_Passport_Photo_Sender.html")
INBOX = []                       # received files, kept in memory only (never written to disk)
INBOX_LOCK = threading.Lock()
INBOX_SEQ = [0]
INBOX_EPOCH = secrets.token_hex(3)   # changes every time the server restarts
INBOX_KEEP_SEC = 20 * 60
INBOX_MAX_ITEMS = 80
INBOX_MAX_BYTES = 200 * 1024 * 1024
META_KEYS = ("v", "k", "s", "st", "sa", "b", "i", "n", "name", "type")

logging.getLogger("werkzeug").setLevel(logging.WARNING)   # no log line for every 1.5 s poll


def _load_token():
    try:
        with open(TOKEN_FILE, "r", encoding="utf-8") as f:
            t = f.read().strip()
        if re.match(r"^[A-Za-z0-9_-]{8,64}$", t):
            return t
    except Exception:
        pass
    return _save_token(secrets.token_urlsafe(12))


def _save_token(t):
    try:
        with open(TOKEN_FILE, "w", encoding="utf-8") as f:
            f.write(t)
    except Exception as e:
        print("[WARN] could not save offline-token.txt:", e)
    return t


LAN_TOKEN = [_load_token()]


def _lan_ips():
    ips = []

    def add(ip):
        if ip and ip not in ips and not ip.startswith(("127.", "169.254.", "0.")):
            ips.append(ip)

    try:   # the address Windows would use to reach the local network (no packet is sent)
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("10.255.255.255", 1))
        add(s.getsockname()[0])
        s.close()
    except Exception:
        pass
    try:
        for ip in socket.gethostbyname_ex(socket.gethostname())[2]:
            add(ip)
    except Exception:
        pass
    priv = [i for i in ips if re.match(r"^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)", i)]
    return priv + [i for i in ips if i not in priv]


def _sender_path():
    env = os.environ.get("CAFE_SENDER_PAGE")   # Cafe Studio ships the phone page inside the app
    if env and os.path.exists(env):
        return env
    for n in SENDER_NAMES:
        p = os.path.join(BASE_DIR, n)
        if os.path.exists(p):
            return p
    try:
        for n in sorted(os.listdir(BASE_DIR)):
            if n.lower().endswith(".html") and "sender" in n.lower():
                return os.path.join(BASE_DIR, n)
    except Exception:
        pass
    return None


def _trim_inbox():
    now = time.time()
    INBOX[:] = [i for i in INBOX if now - i["ts"] <= INBOX_KEEP_SEC]
    while len(INBOX) > INBOX_MAX_ITEMS or sum(len(i["data"]) for i in INBOX) > INBOX_MAX_BYTES:
        if not INBOX:
            break
        INBOX.pop(0)


lan_app = Flask("offline_lan")
lan_app.config["MAX_CONTENT_LENGTH"] = 60 * 1024 * 1024


def _is_local():
    return request.remote_addr in ("127.0.0.1", "::1")


def _origin_ok():
    o = request.headers.get("Origin")
    return (not o) or o == "null" or re.match(r"^https?://(127\.0\.0\.1|localhost)(:\d+)?$", o) is not None


def _local_guard():
    if not (_is_local() and _origin_ok()):
        return Response("forbidden", 403)
    return None


@lan_app.after_request
def _lan_headers(resp):
    resp.headers["Cache-Control"] = "no-store"
    if _is_local() and _origin_ok():   # the tools (file:// or 127.0.0.1) may read the local part
        resp.headers["Access-Control-Allow-Origin"] = "*"
        resp.headers["Access-Control-Allow-Private-Network"] = "true"
        resp.headers["Access-Control-Allow-Headers"] = "*"
    return resp


@lan_app.get("/ping")
def lan_ping():
    return "ok"


@lan_app.get("/send")
def lan_send():
    print("[PHONE] send page opened from", request.remote_addr)
    p = _sender_path()
    if not p:
        return "Put index.html (the phone sender page) in the same folder as bg_server.py", 404
    return send_file(p, mimetype="text/html")


@lan_app.post("/upload")
def lan_upload():
    if not hmac.compare_digest(request.args.get("k", ""), LAN_TOKEN[0]):
        print("[UPLOAD 403] wrong/old QR token from", request.remote_addr)
        return Response("invalid or old QR code - scan again", 403)
    try:
        raw = json.loads(unquote(request.headers.get("X-Meta", "{}")))
    except Exception:
        print("[UPLOAD 400] bad X-Meta:", request.headers.get("X-Meta", "")[:80])
        return Response("bad meta", 400)
    # The LAN inbox accepts only the encrypted v3 envelope. Never accept a plaintext downgrade.
    if not isinstance(raw, dict) or raw != {"v": 1, "k": "encrypted"}:
        print("[UPLOAD 400] meta not accepted:", str(raw)[:80])
        return Response("encrypted upload required", 400)
    data = request.get_data(cache=False)
    if len(data) < 73 or data[0] != 3:
        print("[UPLOAD 400] bad envelope: len=%d first=%s" % (len(data), data[:1].hex()))
        return Response("invalid encrypted envelope", 400)
    meta = {"v": 1, "k": "encrypted"}
    with INBOX_LOCK:
        INBOX_SEQ[0] += 1
        INBOX.append({
            "seq": INBOX_SEQ[0], "ts": time.time(), "tag": "encrypted", "meta": meta,
            "name": "encrypted.bin", "type": "application/octet-stream",
            "data": data,
        })
        _trim_inbox()
    print("[PHONE] file received from", request.remote_addr, "(%d KB)" % (len(data) // 1024))
    return Response("ok", 200)


@lan_app.get("/vendor/<path:name>")
def lan_vendor(name):
    # Expose only the public crypto runtime to phones. OCR/PDF assets remain local-PC-only.
    safe_name = str(name).replace("\\", "/").lstrip("/")
    allowed = {
        "nacl-fast.min.js", "tesseract.min.js", "worker.min.js",
        "tesseract-core.wasm.js", "tesseract-core.wasm",
        "tesseract-core-simd.wasm.js", "tesseract-core-simd.wasm",
        "tesseract-core-lstm.wasm.js", "tesseract-core-lstm.wasm",
        "tesseract-core-simd-lstm.wasm.js", "tesseract-core-simd-lstm.wasm",
        "tessdata/eng.traineddata.gz",
    }
    if safe_name not in allowed:
        return Response("missing", 404)
    if safe_name != "nacl-fast.min.js":
        g = _local_guard()
        if g:
            return g
    p = os.path.join(VENDOR_DIR, *safe_name.split("/"))
    if not os.path.isfile(p):
        return Response("missing", 404)
    mime = "application/javascript" if p.lower().endswith(".js") else ("application/gzip" if p.lower().endswith(".gz") else "application/wasm")
    return send_file(p, mimetype=mime, max_age=0)


@lan_app.get("/lan-info")
def lan_info():
    g = _local_guard()
    if g:
        return g
    if request.args.get("rotate") == "1":
        LAN_TOKEN[0] = _save_token(secrets.token_urlsafe(12))
    ips = _lan_ips()
    return Response(json.dumps({
        "ok": True, "ip": ips[0] if ips else "", "ips": ips, "port": LAN_PORT,
        "token": LAN_TOKEN[0], "sender": bool(_sender_path()), "epoch": INBOX_EPOCH, "ver": SERVER_VER,
    }), mimetype="application/json")


@lan_app.get("/inbox")
def lan_inbox():
    g = _local_guard()
    if g:
        return g
    try:
        after = int(request.args.get("after", "0"))
    except ValueError:
        after = 0
    with INBOX_LOCK:
        _trim_inbox()
        items = [{"seq": i["seq"], "uid": "%s-%d" % (INBOX_EPOCH, i["seq"]), "ts": i["ts"], "tag": i["tag"],
                  "meta": i["meta"], "size": len(i["data"])} for i in INBOX if i["seq"] > after]
    return Response(json.dumps({"epoch": INBOX_EPOCH, "items": items}), mimetype="application/json")


@lan_app.get("/inbox/<int:seq>/file")
def lan_inbox_file(seq):
    g = _local_guard()
    if g:
        return g
    with INBOX_LOCK:
        for i in INBOX:
            if i["seq"] == seq:
                return Response(i["data"], mimetype=i["type"])
    return Response("gone", 404)


def _run_lan_server():
    try:
        lan_app.run(host="0.0.0.0", port=LAN_PORT, threaded=True, use_reloader=False)
    except Exception as e:
        print("[WARN] Offline-mode server could not start on port %d: %s" % (LAN_PORT, e))


threading.Thread(target=_run_lan_server, daemon=True).start()
_ips = _lan_ips()
print("bg_server.py version:", SERVER_VER, "| folder:", BASE_DIR)
print("Offline mode (same WiFi, no internet): phone page = http://%s:%d/send" % (_ips[0] if _ips else "<this-PC-IP>", LAN_PORT))
print("(If Windows Firewall asks about Python, click 'Allow' for Private networks.)")
# ======================= end of OFFLINE MODE =======================

from rembg import remove, new_session

PORT = 5005
ERODE = int(os.environ.get("ERODE", 1))   # was 3: erode kapdon ke edge/patle hisse kha jaata tha
FEATHER = float(os.environ.get("FEATHER", 1.2))
MATTING = os.environ.get("MATTING", "0") == "1"   # default OFF (fast)
RECOVER = os.environ.get("RECOVER", "0") == "1"   # DEFAULT OFF: GrabCut kabhi kabhi parda bhi utha leta tha. 1 = kate kapde wapas lao (experimental)
RECOVER_BAND = float(os.environ.get("RECOVER_BAND", 0.06))   # mask ke aaspaas kitna area check karna (photo size ka fraction)
MATTING_MAX_SIDE = 1200   # skip matting on larger photos (it is very slow)
MAX_SIDE = 1600           # larger photos are downscaled first

# ---------- model load (with fallback) ----------
requested = sys.argv[1] if len(sys.argv) > 1 else "isnet-general-use"
candidates = [requested] + [m for m in ("isnet-general-use", "u2net") if m != requested]

session = None
MODEL = None
for name in candidates:
    try:
        print("Loading model:", name)
        print("(First time it downloads the model - internet needed once. Next time it works offline.)")
        session = new_session(name)
        MODEL = name
        break
    except Exception as e:
        print("[WARN] %s failed to load: %s" % (name, e))
if session is None:
    print("No model could be loaded. Check the internet connection and run again.")
    input("Press Enter to exit...")
    sys.exit(1)
print("Model ready:", MODEL)


# ---------- helpers ----------
def keep_largest_blob(alpha):
    """Removes only very small leftover patches. KEEPS large parts (another person, a hanging scarf).
    Pehle sirf sabse bada blob bachta tha - isi se kapde / doosra insaan delete ho jaata tha."""
    try:
        from scipy import ndimage
    except ImportError:
        return alpha
    a = np.array(alpha)
    mask = a > 128
    labels, n = ndimage.label(mask)
    if n <= 1:
        return alpha
    sizes = ndimage.sum(mask, labels, range(1, n + 1))
    big = float(sizes.max())
    keep = np.zeros_like(mask)
    for i, sz in enumerate(sizes, start=1):
        if sz >= big * 0.03:          # bade tukde rakho
            keep |= labels == i
    keep = ndimage.binary_dilation(keep, iterations=6)
    a = np.where(keep, a, 0).astype(np.uint8)
    return Image.fromarray(a)


def fill_holes(alpha):
    """Fills holes inside clothing (model 'holes' on white/thin fabric)."""
    try:
        from scipy import ndimage
    except ImportError:
        return alpha
    a = np.array(alpha)
    m = a > 128
    filled = ndimage.binary_fill_holes(m)
    a = np.where(filled & ~m, 255, a).astype(np.uint8)
    return Image.fromarray(a)


def recover_clothes(img, alpha):
    """Brings back clothing left outside the AI mask.
    Runs GrabCut in a band around the mask; it only ADDS to the mask and never removes anything."""
    try:
        import cv2
        from scipy import ndimage
    except ImportError:
        return alpha
    a = np.array(alpha)
    h, w = a.shape
    if (a > 128).sum() < 500:
        return alpha
    sc = min(1.0, 640.0 / max(h, w))
    sw, sh = max(1, int(w * sc)), max(1, int(h * sc))
    rgb = cv2.resize(np.array(img.convert("RGB")), (sw, sh), interpolation=cv2.INTER_AREA)
    m = cv2.resize((a > 128).astype(np.uint8), (sw, sh), interpolation=cv2.INTER_NEAREST).astype(bool)
    band = max(4, int(max(sw, sh) * RECOVER_BAND))
    near = ndimage.binary_dilation(m, iterations=band)          # is se door ka hissa pakka background
    sure_fg = ndimage.binary_erosion(m, iterations=max(2, band // 4))
    gc = np.full((sh, sw), cv2.GC_BGD, np.uint8)
    gc[near] = cv2.GC_PR_BGD
    gc[m] = cv2.GC_PR_FGD
    gc[sure_fg] = cv2.GC_FGD
    try:
        bgd = np.zeros((1, 65), np.float64)
        fgd = np.zeros((1, 65), np.float64)
        cv2.grabCut(rgb, gc, None, bgd, fgd, 4, cv2.GC_INIT_WITH_MASK)
    except Exception as e:
        print("[WARN] recover skip:", e)
        return alpha
    fg = (gc == cv2.GC_FGD) | (gc == cv2.GC_PR_FGD)
    add = fg & ~m & near
    # chhote random tukde mat jodo: sirf wahi naya hissa jo mask se juda ho aur kaafi bada ho
    lab, n = ndimage.label(add)
    keep = np.zeros_like(add)
    min_px = 0.0004 * sw * sh
    touch = ndimage.binary_dilation(m, iterations=2)
    for i in range(1, n + 1):
        comp = lab == i
        if comp.sum() >= min_px and (comp & touch).any():
            keep |= comp
    if not keep.any():
        return alpha
    keep = ndimage.binary_closing(keep | m, iterations=2) & (keep | m)
    up = cv2.resize(keep.astype(np.uint8) * 255, (w, h), interpolation=cv2.INTER_LINEAR)
    up = cv2.GaussianBlur(up, (0, 0), 1.0)
    return Image.fromarray(np.maximum(a, up).astype(np.uint8))


def clean_alpha(alpha, erode=3, feather=1.2):
    """Removes halo/fringe and softens edges."""
    a = np.array(alpha)
    a = np.where(a < 12, 0, a)
    a = np.where(a > 240, 255, a).astype(np.uint8)
    alpha = Image.fromarray(a)
    if erode and erode > 1:
        alpha = alpha.filter(ImageFilter.MinFilter(erode if erode % 2 else erode + 1))
    if feather:
        alpha = alpha.filter(ImageFilter.GaussianBlur(feather))
    return alpha


def cut_out(img, erode=ERODE, feather=FEATHER, matting=MATTING):
    img = ImageOps.exif_transpose(img).convert("RGB")
    img.thumbnail((MAX_SIDE, MAX_SIDE))   # downscale large photos (saves RAM/time)
    use_matting = matting and max(img.size) <= MATTING_MAX_SIDE
    try:
        if use_matting:
            out = remove(
                img,
                session=session,
                alpha_matting=True,
                alpha_matting_foreground_threshold=240,
                alpha_matting_background_threshold=10,
                alpha_matting_erode_size=10,
            )
        else:
            out = remove(img, session=session)
    except Exception as e:
        # if matting fails, try without matting
        print("[WARN] matting failed, continuing without matting:", e)
        out = remove(img, session=session)
    out = out.convert("RGBA")
    r, g, b, a = out.split()
    a = keep_largest_blob(a)
    a = fill_holes(a)
    if RECOVER:
        a = recover_clothes(img, a)
    a = clean_alpha(a, erode=erode, feather=feather)
    return Image.merge("RGBA", (r, g, b, a))


# warm-up in the background (server is ready immediately, without matting)
import threading


def _warmup():
    try:
        cut_out(Image.new("RGB", (128, 128), (200, 200, 200)), matting=False)
        print("[OK] Warm-up done.")
    except Exception as e:
        print("[WARN] warm-up fail:", e)


threading.Thread(target=_warmup, daemon=True).start()

app = Flask(__name__)
CORS(app)


@app.after_request
def allow_private_network(resp):
    resp.headers["Access-Control-Allow-Private-Network"] = "true"
    return resp


@app.get("/")
def home():
    # Optional: open http://127.0.0.1:5005/ to use the tool from here (no browser permission problems).
    # Keep passport-photo-tool.html in the same folder as this file.
    f = os.path.join(os.path.dirname(os.path.abspath(__file__)), "passport-photo-tool.html")
    if not os.path.exists(f):
        return "Put passport-photo-tool.html in the same folder as bg_server.py", 404
    return send_file(f)


@app.get("/ping")
def ping():
    return "ok"


def _restart_command():
    """Windows: this server stops; 2 s later scan_bridge starts (it stops the 8765 bridge and restarts the BG server)."""
    for n in ("start_scan_bridge.vbs", "Start_BG_Server_Hidden.vbs"):
        f = os.path.join(BASE_DIR, n)
        if os.path.exists(f):
            return 'ping -n 3 127.0.0.1 >nul & wscript.exe "%s"' % f
    return None


@app.post("/restart")
def restart_servers():
    """HTML ke RESTART SERVERS button se: BG server + offline server (5005/5006) + Scan Bridge (8765) sab dobara start."""
    o = request.headers.get("Origin")
    if request.remote_addr not in ("127.0.0.1", "::1") or not _origin_ok():
        return Response("forbidden", 403)
    cmd = _restart_command()
    if cmd is None:
        return Response("start_scan_bridge.vbs / Start_BG_Server_Hidden.vbs not found next to bg_server.py", 404)
    if os.environ.get("RESTART_DRYRUN") == "1":
        return Response("dryrun: " + cmd, 200)

    def _go():
        time.sleep(0.4)                      # pehle response browser tak pahunche
        try:
            import subprocess
            flags = 0x00000008 | 0x08000000  # DETACHED_PROCESS | CREATE_NO_WINDOW
            subprocess.Popen(cmd, shell=True, creationflags=flags if os.name == "nt" else 0, close_fds=True)
        except Exception as e:
            print("[WARN] restart helper failed:", e)
            return
        os._exit(0)                          # port 5005/5006 free ho jaate hain

    threading.Thread(target=_go, daemon=True).start()
    return Response("restarting", 200)


@app.post("/remove")
def remove_bg():
    data = request.files["image_file"].read()
    # optional per-request tuning: form fields erode / feather
    erode = int(request.form.get("erode", ERODE))
    feather = float(request.form.get("feather", FEATHER))
    res = cut_out(Image.open(io.BytesIO(data)), erode=erode, feather=feather)
    buf = io.BytesIO()
    res.save(buf, "PNG")                         # PNG bytes with transparent background
    return Response(buf.getvalue(), mimetype="image/png")


print("\nServer ready on http://127.0.0.1:%d  - keep this window open." % PORT)
app.run(host="127.0.0.1", port=PORT, threaded=True)
