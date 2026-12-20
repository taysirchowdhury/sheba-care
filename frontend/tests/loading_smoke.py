"""Browser regression for the production build, using synthetic HTTP responses.

From the repository root:
  npm run build --workspace frontend
  python -m pip install playwright
  python -m playwright install chromium
  python frontend/tests/loading_smoke.py

Optional: SHEBA_TEST_CHROMIUM points to an already installed Chromium executable.
This test never contacts the hosted API or uses real account data.
"""
import json
import os
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

DIST = Path(__file__).resolve().parents[1] / 'dist'
assert (DIST / 'index.html').is_file(), 'Build the frontend first.'
gate = threading.Event()
gate.set()
session = (401, {'message': 'Please sign in to continue.'})
requests = []


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(DIST), **kwargs)

    def log_message(self, *args):
        pass

    def do_GET(self):
        path = urlsplit(self.path).path
        if path.startswith('/api/v1/'):
            requests.append(path)
            if path == '/api/v1/auth/session':
                # Capture the response for this particular request.
                status, body = session
                gate.wait(20)
            elif path == '/api/v1/care-directory':
                status, body = 200, {'listings': [], 'page': 1, 'hasMore': False}
            else:
                status, body = 503, {'message': 'Synthetic test response'}
            content = json.dumps(body).encode()
            try:
                self.send_response(status)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(content)))
                self.send_header('Cache-Control', 'no-store')
                self.end_headers()
                self.wfile.write(content)
            except (BrokenPipeError, ConnectionResetError):
                pass
            return
        if not path.startswith('/assets/') and not Path(DIST / path.lstrip('/')).is_file():
            self.path = '/index.html'
        super().do_GET()


def page_for(browser, origin, width=1280):
    context = browser.new_context(viewport={'width': width, 'height': 900})
    # Block all external HTTP and intercept WebSockets without connecting upstream.
    context.route('**/*', lambda route: route.continue_() if route.request.url.startswith(origin + '/') else route.abort())
    context.route_web_socket('**/*', lambda ws: None)
    return context.new_page()


def landing(page):
    expect(page.locator('#care-title')).to_be_visible()
    expect(page.get_by_role('link', name='Doctors', exact=True)).to_be_visible()


def close(page):
    page.context.close()


def run(browser, origin):
    global session

    # Hold session indefinitely: the entire public landing page must still render.
    gate.clear()
    page = page_for(browser, origin, 390)
    downloaded = []
    page.on('request', lambda req: downloaded.append(req.url) if req.resource_type == 'script' else None)
    page.goto(origin + '/', wait_until='domcontentloaded')
    landing(page)
    expect(page.get_by_text('Connecting to the server…', exact=False)).to_be_visible(timeout=6000)
    assert not any('/assets/InventoryWorkspace-' in url or '/assets/PatientAccount-' in url for url in downloaded)
    assert page.get_by_role('link', name='Sign in', exact=False).count() == 0
    assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1')
    gate.set()
    expect(page.get_by_role('link', name='Sign in', exact=False)).to_be_visible()
    expect(page.get_by_text('Connecting to the server…', exact=False)).to_have_count(0)
    close(page)
    print('PASS: public homepage, mobile layout, delayed session, deferred feature downloads')

    # A server-side 503 cannot erase the public page or be treated as logout.
    session = (503, {'message': 'Sleeping'})
    page = page_for(browser, origin)
    page.goto(origin + '/')
    landing(page)
    expect(page.get_by_role('button', name='Retry connection')).to_be_visible()
    assert page.get_by_role('link', name='Sign in', exact=False).count() == 0
    session = (401, {'message': 'Please sign in to continue.'})
    page.get_by_role('button', name='Retry connection').click()
    expect(page.get_by_role('link', name='Sign in', exact=False)).to_be_visible()
    close(page)
    print('PASS: public connection failure and recovery')

    # Accelerate only browser time to verify the configured 90-second deadline.
    gate.clear()
    page = page_for(browser, origin)
    page.clock.install()
    page.goto(origin + '/', wait_until='domcontentloaded')
    landing(page)
    expect(page.get_by_role('link', name='Sign in', exact=False)).to_have_count(0)
    page.clock.fast_forward(91_000)
    expect(page.get_by_text('The server is taking longer than expected.', exact=False)).to_be_visible()
    landing(page)
    gate.set()
    page.get_by_role('button', name='Retry connection').click()
    expect(page.get_by_role('link', name='Sign in', exact=False)).to_be_visible()
    close(page)
    print('PASS: session deadline aborts safely and retry succeeds')

    # Private routes remain gated. No account info or protected API calls before verification.
    gate.clear()
    requests.clear()
    page = page_for(browser, origin)
    page.goto(origin + '/account', wait_until='domcontentloaded')
    expect(page.get_by_text('Connecting securely to Sheba-Care…', exact=True)).to_be_visible()
    assert page.get_by_role('heading', name='My account').count() == 0
    assert all(path == '/api/v1/auth/session' for path in requests)
    gate.set()
    page.wait_for_url(origin + '/login')
    expect(page.get_by_role('heading', name='Sign in', exact=False)).to_be_visible()
    close(page)
    print('PASS: unauthenticated private route waits and redirects')

    # Existing public directories are not delayed by the independent session.
    gate.clear()
    page = page_for(browser, origin)
    page.goto(origin + '/pharmacies', wait_until='domcontentloaded')
    expect(page.get_by_role('heading', name='Find a pharmacy.')).to_be_visible()
    expect(page.get_by_text('No pharmacies are listed yet')).to_be_visible()
    gate.set()
    close(page)
    print('PASS: lazy public directory and independent API request')

    account = {'name': 'Synthetic Doctor', 'email': 'doctor@example.test', 'role': 'doctor',
               'provider': {'organization': 'Synthetic Clinic', 'location': 'Dhaka', 'status': 'pending'}}
    session = (200, {'account': account})
    page = page_for(browser, origin)
    page.goto(origin + '/')
    page.wait_for_url(origin + '/home/doctor')
    expect(page.get_by_role('heading', name='Application under review')).to_be_visible()
    page.goto(origin + '/account')
    expect(page.get_by_role('heading', name='Switch accounts')).to_be_visible()
    close(page)
    print('PASS: signed-in provider redirect and role mismatch')

    # All four role-specific landing routes still resolve using the accepted session.
    for role, destination, heading in [
        ('patient', '/home', None),
        ('pharmacy', '/home/pharmacy', 'Inventory'),
        ('admin', '/home/admin', 'Provider review'),
    ]:
        account = {'name': 'Synthetic account', 'email': f'{role}@example.test', 'role': role}
        if role == 'pharmacy':
            account['provider'] = {'organization': 'Synthetic Pharmacy', 'location': 'Dhaka', 'status': 'approved'}
        session = (200, {'account': account})
        page = page_for(browser, origin)
        page.goto(origin + '/', wait_until='domcontentloaded')
        page.wait_for_url(origin + destination, wait_until='domcontentloaded')
        if heading:
            expect(page.get_by_role('heading', name=heading, exact=True)).to_be_visible()
        else:
            landing(page)
            expect(page.locator('.assistant-launcher')).to_be_visible()
        close(page)
    print('PASS: patient assistant, approved pharmacy and administrator route modules')

    # A missing route asset must leave the public navigation and a recovery action.
    session = (401, {'message': 'Please sign in to continue.'})
    page = page_for(browser, origin)
    page.route('**/assets/CareDirectory-*.js', lambda route: route.abort())
    page.goto(origin + '/pharmacies')
    expect(page.get_by_role('heading', name='Unable to open this page')).to_be_visible()
    expect(page.get_by_role('link', name='Doctors', exact=True)).to_be_visible()
    expect(page.get_by_role('button', name='Reload page')).to_be_visible()
    page.unroute('**/assets/CareDirectory-*.js')
    page.get_by_role('button', name='Reload page').click()
    expect(page.get_by_role('heading', name='Find a pharmacy.')).to_be_visible()
    close(page)
    print('PASS: route download failure and reload recovery')


if __name__ == '__main__':
    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as playwright:
            options = {'headless': True, 'args': ['--no-sandbox', '--disable-dev-shm-usage']}
            if os.environ.get('SHEBA_TEST_CHROMIUM'):
                options['executable_path'] = os.environ['SHEBA_TEST_CHROMIUM']
            browser = playwright.chromium.launch(**options)
            try:
                run(browser, f'http://127.0.0.1:{server.server_port}')
            finally:
                gate.set()
                browser.close()
    finally:
        server.shutdown()
        server.server_close()
