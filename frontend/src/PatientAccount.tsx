import { useState, type FormEvent } from 'react';
import { messageFor, portalHome, request, type Account, type Role } from './client';
import { FavoriteMedicines } from './MedicineCatalog';

const roleLabel: Record<Role, string> = {
  patient: 'Patient account', doctor: 'Doctor portal', pharmacy: 'Pharmacy portal', admin: 'Administration',
};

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
      const endpoint = applying ? `signup/${role}` : mode;
      const { account } = await request<{ account: Account }>(`/auth/${endpoint}`, {
        body: Object.fromEntries(new FormData(event.currentTarget)),
      });
      window.location.replace(portalHome[account.role]);
    } catch (error) {
      setMessage(messageFor(error));
      setBusy(false);
    }
  }

  const signupHref = provider ? `${portalHome[role]}/apply` : '/signup';
  const loginHref = role === 'patient' ? '/login' : portalHome[role];
  const title = applying ? `Apply as a ${role === 'doctor' ? 'doctor' : 'pharmacy operator'}`
    : signup ? 'Create your account' : 'Sign in to Sheba-Care';

  return (
    <main id="main-content" className="content-narrow">
      <section className="account-panel" aria-labelledby="account-title">
        <p className="eyebrow">{roleLabel[role]}</p>
        <h1 id="account-title">{title}</h1>
        {applying && <p>Sheba-Care reviews your application before enabling your workspace.</p>}
        <form className="mt-7 grid gap-5" onSubmit={submit} aria-busy={busy}>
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
          <div>
            <label>Password
              <input name="password" type="password" required minLength={signup ? 12 : 1} maxLength={128}
                autoComplete={signup ? 'new-password' : 'current-password'} aria-describedby={signup ? 'password-hint' : undefined} />
            </label>
            {signup && <p className="field-hint" id="password-hint">Use at least 12 characters.</p>}
          </div>
          {message && <p role="alert" className="form-message">{message}</p>}
          <button className="button w-full" type="submit" disabled={busy}>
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

export function SignOut() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function signOut() {
    setBusy(true);
    setMessage('');
    try {
      await request('/auth/logout', { body: {} });
      window.location.replace('/');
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

export function PatientHome({ account }: { account: Account }) {
  return (
    <main id="main-content" className="patient-home">
      <h1>My account</h1>
      <section className="home-link" aria-label="Patient account details">
        <dl className="account-details">
          <div><dt>Full name</dt><dd>{account.name}</dd></div>
          <div><dt>Email address</dt><dd>{account.email}</dd></div>
        </dl>
        <SignOut />
      </section>
      <FavoriteMedicines />
    </main>
  );
}

export function ProviderHome({ account, refresh }: { account: Account; refresh: () => void }) {
  const provider = account.provider;
  const statuses = {
    pending: 'Application under review',
    approved: 'Application approved',
    rejected: 'Application not approved',
    suspended: 'Workspace suspended',
  };
  return <main id="main-content" className="patient-home">
    <p className="eyebrow">{roleLabel[account.role]}</p>
    <h1>{provider?.organization ?? account.name}</h1>
    <section className="home-link" aria-label="Provider account status">
      <div>
        <h2>{provider ? statuses[provider.status] : 'Provider access unavailable'}</h2>
        {provider && <p>{provider.location}</p>}
        {provider?.status === 'pending' && <p>Your workspace will open after an administrator approves your application.</p>}
        {provider?.reviewNote && <p>{provider.reviewNote}</p>}
      </div>
      {provider?.status === 'pending' && <button className="button secondary" onClick={refresh}>Check status</button>}
    </section>
    <div className="mt-5"><SignOut /></div>
  </main>;
}
