import { lazy, Suspense, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { CareHome } from './CareHome';
import { ThemeSwitch } from './ThemeSwitch';
import { PageLoading, RouteBoundary, SessionConnectionNotice } from './LoadingState';
import { portalHome, patientBookingReturn, useResource, type Account, type Role } from './client';

import './styles.css';
import './clinical-palette.css';
import './assistant-workspace.css';
import './doctor-discovery.css';
import './consultation-schedule.css';
import './appointments.css';
import './batches.css';
import './comparison.css';
import './clinic-queue.css';

// Keep the public landing page in the initial bundle; load feature workspaces on demand.
const PatientQueue = lazy(() => import('./ClinicQueue').then(m => ({ default: m.PatientQueue })));
const ComparisonPage = lazy(() => import('./ComparisonPage').then(m => ({ default: m.ComparisonPage })));
const SavedComparisons = lazy(() => import('./ComparisonPage').then(m => ({ default: m.SavedComparisons })));
const CareDirectory = lazy(() => import('./CareDirectory').then(m => ({ default: m.CareDirectory })));
const AppointmentsPage = lazy(() => import('./AppointmentPages').then(m => ({ default: m.AppointmentsPage })));
const DoctorAvailability = lazy(() => import('./ConsultationSchedule').then(m => ({ default: m.DoctorAvailability })));
const DoctorDiscovery = lazy(() => import('./DoctorDiscovery').then(m => ({ default: m.DoctorDiscovery })));
const AssistantWidget = lazy(() => import('./AssistantWidget').then(m => ({ default: m.AssistantWidget })));
const AccountsPage = lazy(() => import('./PatientAccount').then(m => ({ default: m.AccountsPage })));
const PatientAccount = lazy(() => import('./PatientAccount').then(m => ({ default: m.PatientAccount })));
const ProviderHome = lazy(() => import('./PatientAccount').then(m => ({ default: m.ProviderHome })));
const PortalMismatch = lazy(() => import('./PatientAccount').then(m => ({ default: m.PortalMismatch })));
const AdminReview = lazy(() => import('./AdminReview').then(m => ({ default: m.AdminReview })));
const MedicineOffers = lazy(() => import('./MedicineOffers').then(m => ({ default: m.MedicineOffers })));
const InventoryWorkspace = lazy(() => import('./InventoryWorkspace').then(m => ({ default: m.InventoryWorkspace })));
const MedicineCatalog = lazy(() => import('./MedicineCatalog').then(m => ({ default: m.MedicineCatalog })));
const MedicineDetails = lazy(() => import('./MedicineCatalog').then(m => ({ default: m.MedicineDetails })));
const CatalogAdmin = lazy(() => import('./CatalogAdmin').then(m => ({ default: m.CatalogAdmin })));
const CartPage = lazy(() => import('./PickupPages').then(m => ({ default: m.CartPage })));
const MyOrders = lazy(() => import('./PickupPages').then(m => ({ default: m.MyOrders })));
const PaymentReturn = lazy(() => import('./PickupPages').then(m => ({ default: m.PaymentReturn })));
const PharmacyFinder = lazy(() => import('./PickupPages').then(m => ({ default: m.PharmacyFinder })));
const PharmacyPage = lazy(() => import('./PickupPages').then(m => ({ default: m.PharmacyPage })));


function PageNotFound() {
  return <main id="main-content" className="content-narrow">
    <h1>Page not found</h1>
    <a className="button mt-6" href="/">Go to home</a>
  </main>;
}

const path = window.location.pathname.replace(/\/+$/, '') || '/';
const entrance = Object.entries(portalHome).find(([role, home]) => role !== 'patient' && path === home)?.[0] as Role | undefined;
const applicant = path === '/home/doctor/apply' ? 'doctor' : path === '/home/pharmacy/apply' ? 'pharmacy' : undefined;
const pharmacyView = path === '/home/pharmacy/batches' ? 'batches' : path === '/home/pharmacy/history' ? 'history'
  : path === '/home/pharmacy/offers' ? 'offers' : path === '/home/pharmacy/pickup' ? 'pickup' : path === '/home/pharmacy/orders' ? 'orders' : undefined;
const doctorPractice = path === '/home/doctor/practice';
const doctorSchedule = path === '/home/doctor/schedule';
const doctorAppointments = path === '/home/doctor/appointments';
const patientAppointments = path === '/appointments';
const doctorQueue = path === '/home/doctor/queue';
const patientQueue = path === '/clinic-queue';
const availabilityDoctorId = path.match(/^\/doctors\/([a-f0-9]{24})\/availability$/i)?.[1];
const discoveryPage = path === '/doctors' ? 'doctor' : path === '/pharmacies' ? 'pharmacy' : undefined;
const isCareHome = path === '/' || path === '/home';
const medicineId = path.match(/^\/medicines\/([a-zA-Z0-9-]{1,100})$/)?.[1];
const comparisonId = path.match(/^\/medicines\/([a-zA-Z0-9-]{1,100})\/comparison$/)?.[1];
const savedComparisons = path === '/saved-comparisons';
const adminCatalog = path === '/home/admin/catalog';
const pharmacyId = path.match(/^\/pharmacies\/([a-zA-Z0-9-]{1,100})$/)?.[1];
const patientPickup = path === '/cart' || path === '/orders' || path === '/orders/payment-return';
const pickupPage = path === '/pharmacy-pickup' || Boolean(pharmacyId) || patientPickup;
const medicinePage = path === '/medicine-offers' || path === '/medicines' || Boolean(medicineId || comparisonId);
const publicPage = path === '/' || Boolean(discoveryPage || availabilityDoctorId || medicinePage || (pickupPage && !patientPickup));
const sessionTimeoutMs = 90_000; // Allow a sleeping free host to wake, then offer a retry.
const knownPage = ['/', '/signup', '/login', '/home', '/account', '/medicine-offers', '/doctors', '/pharmacies'].includes(path) || entrance || applicant || pharmacyView || doctorPractice || doctorSchedule || doctorAppointments || doctorQueue || availabilityDoctorId || medicinePage || adminCatalog || pickupPage || patientAppointments || patientQueue || savedComparisons;

function App() {
  const { data, error, loading, refresh } = useResource<{ account: Account | null }>('/auth/session', true, sessionTimeoutMs);
  const account = data?.account ?? null;
  const home = account ? portalHome[account.role] : '/';
  const requestedRole: Role | undefined = patientPickup || patientAppointments || patientQueue || savedComparisons || path === '/home' || path === '/account' || path === '/login' || path === '/signup' ? 'patient'
    : applicant ?? entrance ?? (doctorPractice || doctorSchedule || doctorAppointments || doctorQueue ? 'doctor' : pharmacyView ? 'pharmacy' : adminCatalog ? 'admin' : undefined);
  const wrongPortal = Boolean(account && requestedRole && requestedRole !== account.role);
  const target = data && !wrongPortal && (account && (path === '/' || path === '/login' || path === '/signup' || applicant)
    ? (account.role === 'patient' && (path === '/login' || path === '/signup') ? patientBookingReturn() ?? home : home) : !account && (path === '/home' || path === '/account' || patientPickup || patientAppointments || patientQueue || savedComparisons) ? '/login' : !account && (doctorPractice || doctorSchedule || doctorAppointments || doctorQueue) ? portalHome.doctor : !account && pharmacyView ? portalHome.pharmacy : !account && adminCatalog ? portalHome.admin : null);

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
  const title = doctorQueue || patientQueue ? 'Clinic queue' : savedComparisons ? 'Saved comparisons' : comparisonId ? 'Compare pharmacy offers' : patientAppointments ? 'My appointments' : doctorAppointments ? 'Appointments' : patientPickup ? (path === '/cart' ? 'Your cart' : path === '/orders/payment-return' ? 'Test payment' : 'My orders') : pharmacyView === 'orders' ? 'Pickup orders' : pharmacyView === 'batches' ? 'Batches & expiry' : pharmacyView === 'pickup' ? 'Pickup settings' : pickupPage ? 'Pharmacy pickup' : path === '/medicines' || medicineId || adminCatalog ? 'Medicine catalog' : (path === '/medicine-offers' || pharmacyView === 'offers') ? 'Medicine offers' : pharmacyView === 'history' ? 'Movement history'
    : entrance === 'pharmacy' && pharmacyWorkspace ? 'Inventory'
    : entrance === 'admin' && account?.role === 'admin' ? 'Provider applications'
    : doctorSchedule ? 'Consultation schedule'
    : availabilityDoctorId ? 'Consultation availability'
    : doctorPractice ? 'Practice listing'
    : path === '/account' ? 'My account'
    : discoveryPage === 'doctor' ? 'Find a doctor' : discoveryPage === 'pharmacy' ? 'Find a pharmacy'
    : applicant || path === '/signup' ? 'Create an account'
    : path === '/login' || entrance && !account ? 'Sign in' : 'Home';
  useEffect(() => { document.title = `${title} · Sheba-Care`; }, [title]);

  const skip = <a className="skip-link" href="#main-content">Skip to content</a>;
  if (pharmacyWorkspace && !target && !wrongPortal && !error) return <>{skip}<RouteBoundary><Suspense fallback={<PageLoading />}><InventoryWorkspace account={account} view={pharmacyView ?? 'inventory'} /></Suspense></RouteBoundary></>;

  if (data && !target && !wrongPortal && !error && account?.role === 'admin' && (entrance === 'admin' || adminCatalog)) {
    return <>{skip}<RouteBoundary><Suspense fallback={<PageLoading />}>{adminCatalog ? <CatalogAdmin account={account} /> : <AdminReview account={account} />}</Suspense></RouteBoundary></>;
  }
  if (data && !target && !wrongPortal && !error && account && (entrance === 'doctor' || doctorPractice || doctorSchedule || doctorAppointments || doctorQueue || entrance === 'pharmacy' || pharmacyView)) {
    return <>{skip}<RouteBoundary><Suspense fallback={<PageLoading />}><ProviderHome account={account} refresh={refresh} viewPractice={doctorPractice} viewSchedule={doctorSchedule} viewAppointments={doctorAppointments} viewQueue={doctorQueue} /></Suspense></RouteBoundary></>;
  }

  const content = path === '/medicine-offers' ? <MedicineOffers />
    : path === '/medicines' ? <MedicineCatalog />
    : comparisonId ? <ComparisonPage id={comparisonId} account={account} />
    : medicineId ? <MedicineDetails id={medicineId} account={account} />
    : path === '/pharmacy-pickup' ? <PharmacyFinder />
    : pharmacyId ? <PharmacyPage id={pharmacyId} account={account} />
    : availabilityDoctorId ? <DoctorAvailability doctorId={availabilityDoctorId} account={account} sessionReady={Boolean(data) && !error} />
    : discoveryPage === 'doctor' ? <DoctorDiscovery />
    : discoveryPage === 'pharmacy' ? <CareDirectory role="pharmacy" />
    // The anonymous landing page contains no account or private data. A resolved
    // signed-in session still follows the original role-specific redirect.
    : path === '/' && !target ? <CareHome />
    : target || loading && !data
    ? <PageLoading message={target ? 'Opening your page…' : 'Connecting securely to Sheba-Care…'} />
    : error ? <main id="main-content" className="content-narrow">
      <p role="alert">{error}</p><button className="button mt-4" onClick={refresh}>Try again</button>
    </main>
    : wrongPortal && account && requestedRole ? <PortalMismatch account={account} requestedRole={requestedRole} />
    : isCareHome ? <CareHome />
    : path === '/signup' || applicant ? <AccountsPage mode="signup" role={applicant} />
    : path === '/login' || entrance && !account ? <AccountsPage mode="login" role={entrance} />
    : path === '/account' && account ? <PatientAccount account={account} />
    : savedComparisons && account?.role === 'patient' ? <SavedComparisons />
    : patientQueue && account?.role === 'patient' ? <PatientQueue />
    : patientAppointments && account?.role === 'patient' ? <AppointmentsPage />
    : path === '/cart' && account?.role === 'patient' ? <CartPage />
    : path === '/orders' && account?.role === 'patient' ? <MyOrders />
    : path === '/orders/payment-return' && account?.role === 'patient' ? <PaymentReturn />
    : <PageNotFound />;

  return <div className="site">{skip}
    {import.meta.env.VITE_SHEBA_BACKEND_ORIGIN && <aside className="coursework-notice" role="note">University project demonstration. Listings are synthetic; do not use for healthcare decisions or real payments, or enter personal medical information.</aside>}
    <header className={`site-header ${isCareHome || discoveryPage || availabilityDoctorId || medicinePage || pickupPage || patientAppointments || patientQueue || savedComparisons || path === '/account' ? 'care-site-header' : ''}`}>
      <div className="site-bar">
        <a className="brand" href={home}><img src="/sheba-mark.svg" alt="" width="37" height="37" /><span>Sheba-Care</span></a>
        {(isCareHome || discoveryPage || availabilityDoctorId || medicinePage || pickupPage || patientAppointments || patientQueue || savedComparisons || path === '/account') && <nav className="care-navigation" aria-label="Care navigation">
          <a href="/doctors" aria-current={path === '/doctors' || availabilityDoctorId ? 'page' : undefined}>Doctors</a>
          <a href="/pharmacies" aria-current={path === '/pharmacies' || pickupPage && !patientPickup ? 'page' : undefined}>Pharmacies</a>
          <a href="/medicine-offers" aria-current={medicinePage ? 'page' : undefined}>Medicines</a>
        </nav>}
        <div className="site-account">
          <ThemeSwitch />
          {account?.role === 'patient' && !wrongPortal && <a className="button secondary care-cart-link" href="/cart" aria-label="Cart" aria-current={path === '/cart' ? 'page' : undefined}><svg className="care-cart-icon" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2 3h3l2.4 12h12.5l2-8H6"/><circle cx="9" cy="20" r="1"/><circle cx="19" cy="20" r="1"/></svg><span>Cart</span></a>}
          {data && !error && !target && !wrongPortal && (account
            ? (account.role === 'patient' ? path !== '/account' : path !== home) && <a className="button secondary care-account-link" aria-label={account.role === 'patient' ? 'My account' : 'My workspace'} href={account.role === 'patient' ? '/account' : home}><svg className="care-account-icon" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><circle cx="12" cy="7" r="4"/><path d="M4 21v-2a7 7 0 0 1 7-7h2a7 7 0 0 1 7 7v2"/></svg><span>{account.role === 'patient' ? 'My account' : 'My workspace'}</span> <span className="care-arrow" aria-hidden="true" /></a>
            : path === '/' || medicinePage || discoveryPage || availabilityDoctorId || pickupPage ? <a className="button" href="/login">Sign in <span className="care-arrow" aria-hidden="true" /></a> : null)}
        </div>
      </div>
    </header>
    {publicPage && !target && <SessionConnectionNotice pending={loading && !data} error={error} retry={refresh} />}
    <RouteBoundary><Suspense fallback={<PageLoading />}>{knownPage ? content : <PageNotFound />}</Suspense></RouteBoundary>
    {data && !target && !wrongPortal && !error && knownPage && account?.role === 'patient' &&
      <RouteBoundary ancillary><Suspense fallback={null}><AssistantWidget key={account.email} /></Suspense></RouteBoundary>}
  </div>;
}

createRoot(document.getElementById('root')!).render(<App />);
