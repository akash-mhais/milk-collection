"""Test-only server: serves the app and imitates the small part of Firebase Auth + Realtime Database the app uses.
Usage: python mock_server.py <project dir> <port>.  State is kept in memory."""
import sys, json, os, secrets
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs
from functools import partial

USERS = {}      # email -> {pw, uid}
TOKENS = {}     # token -> uid
DATA = {}       # tree
FAIL = {'patch': 0}
CONFIG = ("const SYNC_CONFIG = { apiKey: 'test-key', authDomain: 'localhost', projectId: 'milk-register-54b35d', appId: 'test', "
          "databaseURL: 'http://127.0.0.1:9000', dbQuery: 'ns=milk-register-54b35d-default-rtdb&', emulator: 'http://127.0.0.1:9099', phone: true };\n")
EMU = "http://127.0.0.1:9099 http://127.0.0.1:9000 http://localhost:9099"

def prune(node):
    if isinstance(node, dict):
        for k in list(node):
            node[k] = prune(node[k])
            if node[k] is None: del node[k]
        return node or None
    return node

def get(path):
    n = DATA
    for p in path:
        if not isinstance(n, dict) or p not in n: return None
        n = n[p]
    return n

def put(path, val):
    n = DATA
    for p in path[:-1]: n = n.setdefault(p, {})
    if val is None: n.pop(path[-1], None)
    else: n[path[-1]] = val

class H(SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
    def send(self, code, obj, ctype='application/json'):
        body = obj.encode() if isinstance(obj, str) else json.dumps(obj).encode()
        self.send_response(code); self.send_header('Content-Type', ctype); self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store'); self.end_headers(); self.wfile.write(body)
    def end_headers(self):
        if not self.path.startswith('/mock'): self.send_header('Cache-Control', 'no-store')
        super().end_headers()
    def body(self):
        return self.rfile.read(int(self.headers.get('Content-Length') or 0)).decode()
    def dbpath(self, u):
        path = [p for p in u.path[len('/mock/db/'):].removesuffix('.json').split('/') if p]
        tok = parse_qs(u.query).get('auth', [''])[0]
        uid = TOKENS.get(tok)
        ok = uid and len(path) >= 2 and path[0] == 'dairies' and path[1] == uid
        return path, ok
    def do_GET(self):
        u = urlparse(self.path)
        if u.path == '/sync-config.js': return self.send(200, CONFIG, 'text/javascript')
        if u.path in ('/', '/index.html', '/farmer.html'):   # let the page talk to the local emulators
            html = open(os.path.join(self.directory, 'farmer.html' if u.path == '/farmer.html' else 'index.html'), encoding='utf-8').read()
            html = html.replace("connect-src 'self'", "connect-src 'self' " + EMU).replace("frame-src ", "frame-src " + EMU + " ")
            return self.send(200, html, 'text/html; charset=utf-8')
        if u.path == '/sw.js': return self.send(404, 'no service worker in tests', 'text/plain')   # it would cache the mock API
        if u.path == '/mock/dump': return self.send(200, DATA)
        if u.path == '/mock/fail': FAIL['patch'] = int(parse_qs(u.query).get('n', ['1'])[0]); return self.send(200, FAIL)
        if u.path.startswith('/mock/db/'):
            path, ok = self.dbpath(u)
            if not ok: return self.send(401, {'error': 'Permission denied'})
            return self.send(200, get(path))
        return super().do_GET()
    def do_POST(self):
        u = urlparse(self.path); raw = self.body()
        if u.path.startswith('/mock/auth/accounts:'):
            kind = u.path.split(':')[1]; j = json.loads(raw); email = j.get('email', '').lower()
            if kind == 'signUp':
                if email in USERS: return self.send(400, {'error': {'message': 'EMAIL_EXISTS'}})
                USERS[email] = {'pw': j['password'], 'uid': 'u' + secrets.token_hex(6)}
            elif kind == 'signInWithPassword':
                if email not in USERS or USERS[email]['pw'] != j.get('password'): return self.send(400, {'error': {'message': 'INVALID_LOGIN_CREDENTIALS'}})
            elif kind == 'sendOobCode': return self.send(200, {'email': email})
            uid = USERS[email]['uid']; tok = secrets.token_hex(12); TOKENS[tok] = uid
            return self.send(200, {'email': email, 'localId': uid, 'idToken': tok, 'refreshToken': 'r-' + uid, 'expiresIn': '3600'})
        if u.path == '/mock/token':
            uid = parse_qs(raw).get('refresh_token', [''])[0][2:]; tok = secrets.token_hex(12); TOKENS[tok] = uid
            return self.send(200, {'id_token': tok, 'refresh_token': 'r-' + uid, 'expires_in': '3600', 'user_id': uid})
        self.send(404, {'error': 'not found'})
    def do_PATCH(self):
        u = urlparse(self.path); raw = self.body()
        path, ok = self.dbpath(u)
        if not ok: return self.send(401, {'error': 'Permission denied'})
        if FAIL['patch'] > 0: FAIL['patch'] -= 1; return self.send(503, {'error': 'unavailable'})
        for k, v in json.loads(raw).items(): put(path + k.split('/'), v)
        prune(DATA)
        self.send(200, {})

if __name__ == '__main__':
    root, port = sys.argv[1], int(sys.argv[2])
    ThreadingHTTPServer(('127.0.0.1', port), partial(H, directory=root)).serve_forever()
