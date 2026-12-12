import { useEffect } from 'react';
import { CareHome } from './CareHome';
import { CareDirectory } from './CareDirectory';
import { ThemeSwitch } from './ThemeSwitch';
import { AssistantWidget } from './AssistantWidget';
import { createRoot } from 'react-dom/client';
import { AccountsPage, PatientAccount, ProviderHome, PortalMismatch } from './PatientAccount';
import { AdminReview } from './AdminReview';
import { MedicineOffers } from './MedicineOffers';
import { InventoryWorkspace } from './InventoryWorkspace';
import { MedicineCatalog, MedicineDetails } from './MedicineCatalog';
import { CatalogAdmin } from './CatalogAdmin';
import { portalHome, useResource, type Account, type Role } from './client';
import './styles.css';
import './clinical-palette.css';
import './assistant-workspace.css';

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
const discoveryPage = path === '/doctors' ? 'doctor' : path === '/pharmacies' ? 'pharmacy' : undefined;
const isCareHome = path === '/' || path === '/home';
const medicineId = path.match(/^\/medicines\/([a-zA-Z0-9-]{1,100})$/)?.[1];
const adminCatalog = path === '/home/admin/catalog';
const medicinePage = path === '/medicine-offers' || path === '/medicines' || Boolean(medicineId);
const knownPage = ['/', '/signup', '/login', '/home', '/account', '/medicine-offers', '/doctors', '/pharmacies'].includes(path) || entrance || applicant || pharmacyView || medicinePage || adminCatalog;

function App() {
  const { data, error, loading, refresh } = useResource<{ account: Account | null }>('/auth/session', true);
  const account = data?.account ?? null;
  const home = account ? portalHome[account.role] : '/';
  const requestedRole: Role | undefined = path === '/home' || path === '/account' || path === '/login' || path === '/signup' ? 'patient'
    : applicant ?? entrance ?? (pharmacyView ? 'pharmacy' : adminCatalog ? 'admin' : undefined);
  const wrongPortal = Boolean(account && requestedRole && requestedRole !== account.role);
  const target = data && !wrongPortal && (account && (path === '/' || path === '/login' || path === '/signup' || applicant)
    ? home : !account && (path === '/home' || path === '/account') ? '/login' : !account && pharmacyView ? portalHome.pharmacy : !account && adminCatalog ? portalHome.admin : null);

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
  const title = path === '/medicines' || medicineId || adminCatalog ? 'Medicine catalog' : (path === '/medicine-offers' || pharmacyView === 'offers') ? 'Medicine offers' : pharmacyView === 'history' ? 'Movement history'
    : entrance === 'pharmacy' && pharmacyWorkspace ? 'Inventory'
    : entrance === 'admin' && account?.role === 'admin' ? 'Provider applications'
    : path === '/account' ? 'My account'
    : discoveryPage === 'doctor' ? 'Find a doctor' : discoveryPage === 'pharmacy' ? 'Find a pharmacy'
    : applicant || path === '/signup' ? 'Create an account'
    : path === '/login' || entrance && !account ? 'Sign in' : 'Home';
  useEffect(() => { document.title = `${title} · Sheba-Care`; }, [title]);

  const skip = <a className="skip-link" href="#main-content">Skip to content</a>;
  if (pharmacyWorkspace && !target && !wrongPortal) return <>{skip}<InventoryWorkspace account={account} view={pharmacyView ?? 'inventory'} /></>;

  if (data && !target && !wrongPortal && !error && account?.role === 'admin' && (entrance === 'admin' || adminCatalog)) {
    return <>{skip}{adminCatalog ? <CatalogAdmin account={account} /> : <AdminReview account={account} />}</>;
  }
  if (data && !target && !wrongPortal && !error && account && (entrance === 'doctor' || entrance === 'pharmacy' || pharmacyView)) {
    return <>{skip}<ProviderHome account={account} refresh={refresh} /></>;
  }

  const content = path === '/medicine-offers' ? <MedicineOffers />
    : path === '/medicines' ? <MedicineCatalog />
    : medicineId ? <MedicineDetails id={medicineId} account={account} />
    : discoveryPage ? <CareDirectory role={discoveryPage} />
    : target || loading && !data
    ? <main id="main-content" className="content-narrow"><p role="status">Loading…</p></main>
    : error ? <main id="main-content" className="content-narrow">
      <p role="alert">{error}</p><button className="button mt-4" onClick={refresh}>Try again</button>
    </main>
    : wrongPortal && account && requestedRole ? <PortalMismatch account={account} requestedRole={requestedRole} />
    : isCareHome ? <CareHome />
    : path === '/signup' || applicant ? <AccountsPage mode="signup" role={applicant} />
    : path === '/login' || entrance && !account ? <AccountsPage mode="login" role={entrance} />
    : path === '/account' && account ? <PatientAccount account={account} />
    : <PageNotFound />;

  return <div className="site">{skip}
    <header className={`site-header ${isCareHome || discoveryPage || medicinePage || path === '/account' ? 'care-site-header' : ''}`}>
      <div className="site-bar">
        <a className="brand" href={home}><img src="/sheba-mark.svg" alt="" width="37" height="37" /><span>Sheba-Care</span></a>
        {(isCareHome || discoveryPage || medicinePage || path === '/account') && <nav className="care-navigation" aria-label="Care navigation">
          <a href="/doctors" aria-current={path === '/doctors' ? 'page' : undefined}>Doctors</a>
          <a href="/pharmacies" aria-current={path === '/pharmacies' ? 'page' : undefined}>Pharmacies</a>
          <a href="/medicine-offers" aria-current={medicinePage ? 'page' : undefined}>Medicines</a>
        </nav>}
        <div className="site-account">
          <ThemeSwitch />
          {data && !target && !wrongPortal && (account
            ? (account.role === 'patient' ? path !== '/account' : path !== home) && <a className="button secondary" href={account.role === 'patient' ? '/account' : home}>{account.role === 'patient' ? 'My account' : 'My workspace'} <span className="care-arrow" aria-hidden="true" /></a>
            : path === '/' || medicinePage || discoveryPage ? <a className="button" href="/login">Sign in <span className="care-arrow" aria-hidden="true" /></a> : null)}
        </div>
      </div>
    </header>
    {knownPage ? content : <PageNotFound />}
    {data && !target && !wrongPortal && !error && knownPage && account?.role === 'patient' && <AssistantWidget key={account.email} />}
  </div>;
}

createRoot(document.getElementById('root')!).render(<App />);
