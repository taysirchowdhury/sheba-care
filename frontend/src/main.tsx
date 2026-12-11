import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { AccountsPage, PatientHome, ProviderHome } from './PatientAccount';
import { AdminReview } from './AdminReview';
import { MedicineOffers } from './MedicineOffers';
import { InventoryWorkspace } from './InventoryWorkspace';
import { MedicineCatalog, MedicineDetails } from './MedicineCatalog';
import { CatalogAdmin } from './CatalogAdmin';
import { portalHome, useResource, type Account, type Role } from './client';
import './styles.css';

function Landing() {
  return (
    <main id="main-content" className="landing">
      <div className="landing-body">
        <section aria-labelledby="landing-title">
          <h1 id="landing-title">Connecting you to care.</h1>
          <p className="intro">Check local pharmacy prices and stock before you visit. Create an account to get started with Sheba-Care.</p>
          <a className="button" href="/signup">Create a patient account</a>
        </section>
        <aside className="landing-aside" aria-labelledby="portal-title">
          <h2 id="portal-title">Provider access</h2>
          <a className="portal-link" href="/home/doctor">Doctor portal <span aria-hidden="true">→</span></a>
          <a className="portal-link" href="/home/pharmacy">Pharmacy portal <span aria-hidden="true">→</span></a>
        </aside>
      </div>
    </main>
  );
}

function PageNotFound() {
  return <main id="main-content" className="content-narrow">
    <h1>Page not found</h1>
    <a className="button mt-6" href="/">Go to home</a>
  </main>;
}

const path = window.location.pathname.replace(/\/+$/, '') || '/';
const entrance = Object.entries(portalHome).find(([role, home]) => role !== 'patient' && path === home)?.[0] as Role | undefined;
const applicant = path === '/home/doctor/apply' ? 'doctor' : path === '/home/pharmacy/apply' ? 'pharmacy' : undefined;
const pharmacyView = path === '/home/pharmacy/history' ? 'history'
  : path === '/home/pharmacy/offers' ? 'offers' : undefined;
// F02 catalog pages: public search and details, and the administrator catalog workspace.
const medicineId = path.match(/^\/medicines\/([a-zA-Z0-9-]{1,100})$/)?.[1];
const adminCatalog = path === '/home/admin/catalog';
const knownPage = ['/', '/signup', '/login', '/home', '/medicine-offers', '/medicines'].includes(path) || entrance || applicant || pharmacyView ||
  medicineId || adminCatalog;

function App() {
  const { data, error, loading, refresh } = useResource<{ account: Account | null }>('/auth/session', true);
  const account = data?.account ?? null;
  const home = account ? portalHome[account.role] : '/';
  const wrongPortal = account && (entrance && entrance !== account.role || path === '/home' && account.role !== 'patient' ||
    pharmacyView && account.role !== 'pharmacy' || adminCatalog && account.role !== 'admin');
  const target = data && (account && (path === '/' || path === '/login' || path === '/signup' || applicant || wrongPortal)
    ? home : !account && path === '/home' ? '/login' : !account && pharmacyView ? portalHome.pharmacy
    : !account && adminCatalog ? portalHome.admin : null);

  useEffect(() => {
    if (target) window.location.replace(target);
  }, [target]);
  useEffect(() => {
    const restore = (event: PageTransitionEvent) => { if (event.persisted) refresh(); };
    window.addEventListener('pageshow', restore);
    return () => window.removeEventListener('pageshow', restore);
  }, [refresh]);

  const pharmacyWorkspace = account?.role === 'pharmacy' && account.provider?.status === 'approved' &&
    (entrance === 'pharmacy' || pharmacyView);
  const title = path === '/medicines' || adminCatalog ? 'Medicine catalog' : (path === '/medicine-offers' || pharmacyView === 'offers') ? 'Medicine offers' : pharmacyView === 'history' ? 'Movement history'
    : entrance === 'pharmacy' && pharmacyWorkspace ? 'Inventory'
    : entrance === 'admin' ? 'Provider applications'
    : path === '/home' ? 'My account'
    : applicant || path === '/signup' ? 'Create an account'
    : path === '/login' || entrance && !account ? 'Sign in' : 'Home';
  useEffect(() => { document.title = `${title} · Sheba-Care`; }, [title]);

  const skip = <a className="skip-link" href="#main-content">Skip to content</a>;
  if (pharmacyWorkspace && !target) return <>{skip}<InventoryWorkspace account={account} view={pharmacyView ?? 'inventory'} /></>;

  const content = path === '/medicine-offers' ? <MedicineOffers />
    : path === '/medicines' ? <MedicineCatalog />
    : target || loading && !data
    ? <main id="main-content" className="content-narrow"><p role="status">Loading…</p></main>
    : error ? <main id="main-content" className="content-narrow">
      <p role="alert">{error}</p><button className="button mt-4" onClick={refresh}>Try again</button>
    </main>
    : path === '/' ? <Landing />
    : path === '/signup' || applicant ? <AccountsPage mode="signup" role={applicant} />
    : path === '/login' || entrance && !account ? <AccountsPage mode="login" role={entrance} />
    : path === '/home' && account ? <PatientHome account={account} />
    : medicineId ? <MedicineDetails id={medicineId} account={account} />
    : adminCatalog && account ? <CatalogAdmin />
    : entrance === 'admin' && account ? <AdminReview />
    : (entrance || pharmacyView) && account ? <ProviderHome account={account} refresh={refresh} />
    : <PageNotFound />;

  return <div className="site">{skip}
    <header className="site-header">
      <div className="site-bar">
        <a className="brand" href={home}><img src="/sheba-mark.svg" alt="" width="37" height="37" /><span>Sheba-Care</span></a>
        <nav className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm" aria-label="Main navigation">
          <a href="/medicines" aria-current={path === '/medicines' || medicineId ? 'page' : undefined}>Medicine catalog</a>
          <a href="/medicine-offers" aria-current={path === '/medicine-offers' ? 'page' : undefined}>Medicine offers</a>
          {data && !target && (account
            ? <a href={home} aria-current={path === home ? 'page' : undefined}>{account.role === 'patient' ? 'My account' : 'My workspace'}</a>
            : path !== '/login' && path !== '/signup' && !entrance && !applicant && <a href="/login">Sign in</a>)}
        </nav>
      </div>
    </header>
    {knownPage ? content : <PageNotFound />}
  </div>;
}

createRoot(document.getElementById('root')!).render(<App />);
