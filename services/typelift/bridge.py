# WF美工助手 · 图层文本识别 · 本地识别助手（后台桥接）
# 由「本文图层识别插件 / TypeLift 2.0.1」的 bridge.py 改造：额外监控 WF美工助手 自己的 PluginData 目录。
# 与 Photoshop 面板通过 %APPDATA%\Adobe\UXP\PluginsStorage\PHSP\<版本>\External\<APPID>\PluginData 交换文件。
# 保持常驻运行即可，全程离线，不上传任何图片。
from pathlib import Path
import os, sys, time, json, re, base64, logging, traceback

# 引擎本体（python / LaMa14 / TypeLift-*）所在目录，默认为脚本自身目录；
# WF 侧的启动脚本用 WFA_TYPELIFT_HOME 指向 %ProgramData%\WF美工助手\typelift。
BASE = Path(os.environ.get('WFA_TYPELIFT_HOME') or Path(__file__).resolve().parent).resolve()
HERE = Path(__file__).resolve().parent
sys.dont_write_bytecode = True
# script19 / english.txt 所在目录
sys.path.insert(0, str(BASE / 'TypeLift-1.9'))
sys.path.insert(0, str(BASE))
sys.path.insert(0, str(HERE))

# 同时兼容 WF美工助手 与独立的 TypeLift 面板，谁发请求都能处理
APPIDS = ('WfArtAssistant', 'com.chenminghai.typelift')
LOG = BASE / 'bridge.log'

logging.basicConfig(
    filename=str(LOG), filemode='a', level=logging.INFO,
    format='%(asctime)s %(levelname)s %(message)s', encoding='utf-8')
log = logging.getLogger('typelift')


def storage_base(name):
    appdata = os.environ.get('APPDATA') or str(Path.home() / 'AppData' / 'Roaming')
    return Path(appdata) / 'Adobe' / 'UXP' / 'PluginsStorage' / name


def find_roots():
    """自动定位所有已安装 Photoshop 版本的数据目录（升级 PS 版本也能用）。"""
    override = os.environ.get('WFA_TYPELIFT_DATA') or os.environ.get('TYPELIFT_DATA')
    if override:
        return [Path(override)]
    out = []
    for host in ('PHSP', 'PHSPBETA'):
        h = storage_base(host)
        if not h.is_dir():
            continue
        for ver in sorted(h.iterdir()):
            if not ver.is_dir() or not ver.name.isdigit():
                continue
            for appid in APPIDS:
                out.append(ver / 'External' / appid / 'PluginData')
    return out


def ensure(dirs):
    ok = []
    for d in dirs:
        try:
            d.mkdir(parents=True, exist_ok=True)
            ok.append(d)
        except OSError as ex:
            log.warning('无法创建数据目录 %s: %s', d, ex)
    return ok


def single_instance():
    try:
        import ctypes
        from ctypes import wintypes
        kernel32 = ctypes.WinDLL('kernel32', use_last_error=True)
        kernel32.CreateMutexW.restype = wintypes.HANDLE
        handle = kernel32.CreateMutexW(None, False, 'Local\\WfArtAssistantTextLayer_2_0_1')
        if ctypes.get_last_error() == 183:  # ERROR_ALREADY_EXISTS
            return None
        return handle
    except Exception:
        return True


def process(f, run):
    key = f.stem
    if not re.fullmatch(r'tl[0-9]{12,26}', key):
        return
    busy = f.with_suffix('.busy')
    raw = f.with_suffix('.rgb')
    out = f.with_suffix('.out')
    tmp = f.with_suffix('.part')
    try:
        if f.stat().st_mtime > time.time() - 0.16:
            return
        f.rename(busy)
    except OSError:
        return
    t0 = time.perf_counter()
    try:
        req = json.loads(busy.read_text(encoding='utf-8-sig'))
        mode = req.get('mode')
        if mode == 'choose':
            import subprocess
            if not isinstance(req.get('targets'), list) or not 1 <= len(req['targets']) <= 80:
                raise ValueError('请选择含文字的图层组')
            if raw.exists() and not (0 < raw.stat().st_size <= 2000000):
                raise ValueError('参考图尺寸不支持')
            subprocess.Popen([sys.executable, '-B', str(BASE / 'TypeLift-2.0.0' / 'chooser.py'), str(busy)])
            return
        if mode == 'ping':
            result = {'ok': True, 'version': '2.0.1'}
        else:
            import numpy as np
            w, h, c = [int(req[i]) for i in ('w', 'h', 'c')]
            if not (0 < w <= 8000 and 0 < h <= 8000 and w * h <= 6000000 and c in (3, 4) and raw.stat().st_size == w * h * c):
                raise ValueError('选区尺寸错误')
            a = np.frombuffer(raw.read_bytes(), np.uint8).reshape(h, w, c)
            if c == 4 and a[:, :, 3].min() < 255:
                raise ValueError('请选择不透明背景')
            result = run(a[:, :, :3].copy(), 'auto')
            log.info('识别完成 %dx%d %.2fs blocks=%s', w, h, time.perf_counter() - t0,
                     len(result.get('blocks', [])) if isinstance(result, dict) else '?')
    except Exception as ex:
        log.error('处理失败: %s\n%s', ex, traceback.format_exc())
        result = {'error': str(ex)}
    try:
        tmp.write_text(json.dumps(result), encoding='utf8')
        tmp.replace(out)
    finally:
        raw.unlink(missing_ok=True)
        busy.unlink(missing_ok=True)


def main():
    from engine import run  # typelift\engine.py -> LaMa14.engine
    handles = ensure(find_roots())
    log.info('助手启动 | python %s | 引擎 %s | 数据目录 %s', sys.version.split()[0], BASE, [str(p) for p in handles])
    print('图层文本识别助手已启动（后台常驻，无窗口）。共监控 %d 个数据目录。' % len(handles), flush=True)
    last_scan = 0.0
    while True:
        try:
            if time.time() - last_scan > 5:
                new = [d for d in find_roots() if d not in handles]
                if new:
                    handles += ensure(new)
                    log.info('新增数据目录 %s', [str(p) for p in new])
                last_scan = time.time()
            for root in handles:
                if not root.is_dir():
                    continue
                for f in root.glob('tl*.req'):
                    try:
                        if f.stat().st_size:
                            process(f, run)
                    except OSError:
                        pass
                for f in root.glob('tl*.out'):
                    if re.fullmatch(r'tl[0-9]{12,26}', f.stem) and time.time() - f.stat().st_mtime > 180:
                        f.unlink(missing_ok=True)
        except Exception:
            log.error('主循环异常\n%s', traceback.format_exc())
        time.sleep(0.2)


if __name__ == '__main__':
    if '--test' in sys.argv:
        # 自检：python.exe bridge.py --test sample.png
        from PIL import Image
        img = Image.open(sys.argv[2]).convert('RGB')
        root = ensure(find_roots())[0]
        f = root / ('tl' + str(time.time_ns()) + '.req')
        f.with_suffix('.rgb').write_bytes(img.tobytes())
        f.write_text(json.dumps(dict(w=img.width, h=img.height, c=3, mode='auto')))
        out = f.with_suffix('.out')
        t0 = time.time()
        for _ in range(600):
            if out.exists():
                break
            time.sleep(0.15)
        if not out.exists():
            print('FAIL 助手无响应')
            sys.exit(2)
        r = json.loads(out.read_text(encoding='utf8'))
        out.unlink(missing_ok=True)
        if 'error' in r:
            print('FAIL', r['error'])
            sys.exit(3)
        patch = len(base64.b64decode(r['patch']))
        print('OK %d blocks, patch=%d bytes, %.1fs' % (len(r['blocks']), patch, time.time() - t0))
        for b in r['blocks']:
            print('  -', b['text'].replace('\r', ' / '), b['font'], round(b['size'], 1))
        sys.exit(0)
    if '--selftest' in sys.argv:
        # 不依赖面板：直接跑一次引擎
        sys.path.insert(0, str(BASE / 'TypeLift-1.9'))
        from PIL import Image
        import numpy as np
        from engine import run
        img = np.array(Image.open(sys.argv[2]).convert('RGB'))
        r = run(img, 'auto')
        print('OK blocks=%d patch=%d' % (len(r['blocks']), len(base64.b64decode(r['patch']))))
        sys.exit(0)
    mutex = single_instance()
    if mutex is None:
        print('已有助手在运行，本次退出。', flush=True)
        sys.exit(0)
    main()
