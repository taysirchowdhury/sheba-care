import { DoctorQueue } from './ClinicQueue';
import { AppointmentsPage } from './AppointmentPages';
import { DoctorSchedulePage } from './ConsultationSchedule';
import { DoctorPracticePage } from './DoctorPractice';
import { ThemeSwitch } from './ThemeSwitch';
import { useState, type FormEvent } from 'react';
import { FavoriteMedicines } from './MedicineCatalog';
import { CareArtwork } from './CareHero';
import { CareIcon } from './CareHome';
import { messageFor, portalHome, request, patientBookingReturn, type Account, type Role } from './client';

const roleLabel: Record<Role, string> = {
  patient: 'Patient account', doctor: 'Doctor portal', pharmacy: 'Pharmacy portal', admin: 'Administration',
};

// Decorative healthcare motifs outside the form; no patient or account data.
function AuthAmbience() {
  return <div className="auth-ambient" aria-hidden="true">
    <span className="auth-float auth-float-doctor"><CareIcon kind="doctor" /></span>
    <span className="auth-float auth-float-pill"><CareIcon kind="medicine" /></span>
    <span className="auth-float auth-float-heart"><CareIcon kind="heart" /></span>
    <span className="auth-float auth-float-shield"><CareIcon kind="shield" /></span>
    <span className="auth-float auth-float-pharmacy"><CareIcon kind="pharmacy" /></span>
    <span className="auth-float auth-float-cross">
      <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M12 5h8v7h7v8h-7v7h-8v-7H5v-8h7z" strokeLinejoin="round"/></svg>
    </span>
    <svg className="auth-ambient-trace" viewBox="0 0 1440 580" preserveAspectRatio="xMidYMid slice" fill="none">
      <path d="M-40 182h120l12-19 16 36 20-58 22 41h92M1198 404h85l12-18 14 28 23-65 20 55h120" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round"/>
      <path d="M-98 526C126 433 136 104 336 55M1120 510c203-58 195-342 420-447" stroke="currentColor" strokeWidth="1" strokeDasharray="3 10"/>
    </svg>
  </div>;
}

export function AccountsPage({ mode, role = 'patient' }: { mode: 'signup' | 'login'; role?: Role }) {
  const signup = mode === 'signup';
  const provider = role === 'doctor' || role === 'pharmacy';
  const applying = signup && provider;
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      const endpoint = signup ? applying ? `signup/${role}` : 'signup' : `login/${role}`;
      const { account } = await request<{ account: Account }>(`/auth/${endpoint}`, {
        body: Object.fromEntries(new FormData(event.currentTarget)),
      });
      window.location.replace(account.role === 'patient' ? patientBookingReturn() ?? portalHome.patient : portalHome[account.role]);
    } catch (error) {
      setMessage(messageFor(error));
      setBusy(false);
    }
  }

  const returnQuery = role === 'patient' && patientBookingReturn() ? '?returnTo=' + encodeURIComponent(patientBookingReturn()!) : '';
  const signupHref = provider ? `${portalHome[role]}/apply` : '/signup' + returnQuery;
  const loginHref = role === 'patient' ? '/login' + returnQuery : portalHome[role];
  const title = applying ? `Apply as a ${role === 'doctor' ? 'doctor' : 'pharmacy operator'}`
    : signup ? 'Create your account' : role === 'admin' ? 'Administrator sign in' : role === 'doctor' ? 'Doctor sign in' : role === 'pharmacy' ? 'Pharmacy sign in' : 'Sign in to Sheba-Care';

  return (
    <main id="main-content" className="auth-page" data-auth-role={role}>
      <AuthAmbience />
      <div className="auth-visual" aria-hidden="true">
        <div className="auth-visual-copy"><p>Connecting You to Care.</p><span>Find care<br /><em>close to home.</em></span></div>
        <CareArtwork />
      </div>
      <section className="account-panel auth-panel" aria-labelledby="account-title">
        <p className="eyebrow">{roleLabel[role]}</p>
        <h1 id="account-title">{title}</h1>
        {applying && <p>Sheba-Care reviews your application before enabling your workspace.</p>}
        {!signup && role !== 'patient' && <p>Use your {role === 'admin' ? 'administrator' : role === 'pharmacy' ? 'pharmacy operator' : 'doctor'} account to continue.</p>}
        {import.meta.env.VITE_SHEBA_BACKEND_ORIGIN && <p className="field-hint">Use test account details only.</p>}
        <form className={`auth-form ${applying ? 'auth-provider-form' : ''}`} onSubmit={submit} aria-busy={busy}>
          {signup && <label>Full name
            <input name="name" autoComplete="name" required minLength={2} maxLength={80} />
          </label>}
          {applying && <>
            <label>{role === 'doctor' ? 'Practice name' : 'Pharmacy name'}
              <input name="organization" autoComplete="organization" required minLength={2} maxLength={100} />
            </label>
            <label>{role === 'doctor' ? 'Professional registration number' : 'Pharmacy license number'}
              <input name="registration" required minLength={3} maxLength={60} />
            </label>
            <label>{role === 'doctor' ? 'Practice location' : 'Pharmacy location'}
              <input name="location" autoComplete="street-address" required minLength={2} maxLength={160} />
            </label>
          </>}
          <label>Email address
            <input name="email" type="email" autoComplete="username" required maxLength={254} />
          </label>
          <div className="auth-password">
            <label>Password
              <input name="password" type="password" required minLength={signup ? 12 : 1} maxLength={128}
                autoComplete={signup ? 'new-password' : 'current-password'} aria-describedby={signup ? 'password-hint' : undefined} />
            </label>
            {signup && <p className="field-hint" id="password-hint">Use at least 12 characters.</p>}
          </div>
          {message && <p role="alert" className="form-message auth-form-wide">{message}</p>}
          <button className="button w-full auth-form-wide" type="submit" disabled={busy}>
            {busy ? 'Please wait…' : applying ? 'Submit application' : signup ? 'Create account' : 'Sign in'}
          </button>
        </form>
        {role !== 'admin' && <p className="account-switch">
          {signup ? 'Already have an account? ' : provider ? 'New to this portal? ' : 'New to Sheba-Care? '}
          <a className="text-link" href={signup ? loginHref : signupHref}>
            {signup ? 'Sign in' : provider ? 'Apply for access' : 'Create an account'}
          </a>
        </p>}
      </section>
    </main>
  );
}

export function SignOut({ returnTo = '/' }: { returnTo?: string } = {}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function signOut() {
    setBusy(true);
    setMessage('');
    try {
      await request('/auth/logout', { body: {} });
      window.location.replace(returnTo);
    } catch (error) {
      setMessage(messageFor(error));
      setBusy(false);
    }
  }

  return <div>
    <button className="button secondary" onClick={signOut} disabled={busy}>{busy ? 'Signing out…' : 'Sign out'}</button>
    {message && <p role="alert" className="form-message">{message}</p>}
  </div>;
}

export function PatientAccount({ account }: { account: Account }) {
  return <main id="main-content" className="patient-profile">
    <div className="patient-profile-heading"><p className="eyebrow">Patient workspace</p><h1>My account</h1><p>Manage access to your Sheba-Care account.</p></div>
    <section className="patient-profile-card" aria-labelledby="patient-profile-title">
      <span className="care-service-icon"><CareIcon kind="person" /></span>
      <div className="patient-profile-info"><h2 id="patient-profile-title">Account details</h2>
        <dl className="account-details"><div><dt>Full name</dt><dd>{account.name}</dd></div><div><dt>Email address</dt><dd>{account.email}</dd></div></dl>
      </div>
      <div className="patient-profile-actions"><a className="button" href="/home">Back to care</a><SignOut /></div>
    </section>
    <nav className="patient-order-links" aria-label="Patient activity"><a className="button secondary" href="/orders">My orders</a><a className="button secondary" href="/appointments">My appointments</a><a className="button secondary" href="/saved-comparisons">Saved comparisons</a><a className="button secondary" href="/clinic-queue">Clinic queue</a></nav>
    <FavoriteMedicines />
  </main>;
}

export function PortalMismatch({ account, requestedRole }: { account: Account; requestedRole: Role }) {
  const returnTo = requestedRole === 'patient' ? '/login' : portalHome[requestedRole];
  return <main id="main-content" className="content-narrow">
    <section className="account-panel">
      <p className="eyebrow">{roleLabel[requestedRole]}</p>
      <h1>Switch accounts</h1>
      <p>You are currently signed in to {roleLabel[account.role].toLowerCase()}. Sign out before accessing this portal.</p>
      <div className="mt-7 flex flex-wrap gap-3">
        <a className="button" href={portalHome[account.role]}>Return to your workspace</a>
        <SignOut returnTo={returnTo} />
      </div>
    </section>
  </main>;
}

export function ProviderHome({ account, refresh, viewPractice = false, viewSchedule = false, viewAppointments = false, viewQueue = false }: { account: Account; refresh: () => void; viewPractice?: boolean; viewSchedule?: boolean; viewAppointments?: boolean; viewQueue?: boolean }) {
  const provider = account.provider;
  const canManagePractice = account.role === 'doctor' && provider?.status === 'approved';
  const editingPractice = viewPractice && canManagePractice;
  const editingSchedule = viewSchedule && canManagePractice;
  const editingAppointments = viewAppointments && canManagePractice;
  const editingQueue = viewQueue && canManagePractice;
  const section = editingQueue ? 'Clinic queue' : editingAppointments ? 'Appointments' : editingSchedule ? 'Consultation schedule' : editingPractice ? 'Practice listing' : 'Account status';
  const statuses = {
    pending: 'Application under review',
    approved: 'Application approved',
    rejected: 'Application not approved',
    suspended: 'Workspace suspended',
  };
  return <div className="workspace provider-workspace">
    <aside className="workspace-sidebar">
      <a className="brand" href={portalHome[account.role]}><img src="/sheba-mark.svg" alt="" width="40" height="40" />Sheba-Care</a>
      <p className="workspace-caption">{roleLabel[account.role]}</p>
      <div className="workspace-identity"><div><strong>{provider?.organization ?? account.name}</strong><small>{account.email}</small></div></div>
      <nav aria-label="Provider navigation">
        <a href={portalHome[account.role]} aria-current={!editingPractice && !editingSchedule && !editingAppointments && !editingQueue ? 'page' : undefined}>Account status</a>
        {canManagePractice && <a href="/home/doctor/practice" aria-current={editingPractice ? 'page' : undefined}>Practice listing</a>}
        {canManagePractice && <a href="/home/doctor/schedule" aria-current={editingSchedule ? 'page' : undefined}>Consultation schedule</a>}
        {canManagePractice && <a href="/home/doctor/appointments" aria-current={editingAppointments ? 'page' : undefined}>Appointments</a>}
        {canManagePractice && <a href="/home/doctor/queue" aria-current={editingQueue ? 'page' : undefined}>Clinic queue</a>}
      </nav>
      <div className="workspace-user"><p>{account.name}</p><SignOut /></div>
    </aside>
    <div className="workspace-content">
      <div className="workspace-bar"><span>{roleLabel[account.role]}</span><span aria-hidden="true">/</span><strong>{section}</strong><ThemeSwitch /></div>
      {editingQueue ? <DoctorQueue /> : editingAppointments ? <AppointmentsPage doctor /> : editingSchedule ? <DoctorSchedulePage /> : editingPractice ? <DoctorPracticePage account={account} /> : <main id="main-content" className="inventory-main">
        <div className="page-heading"><div><h1>{provider?.organization ?? account.name}</h1><p>Manage your provider access.</p></div></div>
        <section className="provider-status-panel" aria-label="Provider account status">
          <div className="page-heading">
            <div><h2>{provider ? statuses[provider.status] : 'Provider access unavailable'}</h2>
              {provider?.status === 'pending' && <p>Your workspace will open after an administrator approves your application.</p>}
              {provider?.reviewNote && <p>{provider.reviewNote}</p>}
            </div>
            {provider && <span className={`admin-badge admin-${provider.status}`}>{provider.status.charAt(0).toUpperCase() + provider.status.slice(1)}</span>}
          </div>
          <dl className="provider-details">
            <div><dt>Account holder</dt><dd>{account.name}</dd></div>
            <div><dt>Email</dt><dd>{account.email}</dd></div>
            {provider && <><div><dt>Organization</dt><dd>{provider.organization}</dd></div><div><dt>Location</dt><dd>{provider.location}</dd></div></>}
          </dl>
          {provider?.status === 'pending' && <button className="button secondary" onClick={refresh}>Check status</button>}
        </section>
      </main>}
    </div>
  </div>;
}
