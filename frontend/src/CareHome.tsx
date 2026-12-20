import { CareHero } from './CareHero';

export type CareService = 'doctor' | 'pharmacy' | 'medicine';

export function CareIcon({ kind, className }: { kind: CareService | 'search' | 'pin' | 'shield' | 'heart' | 'person'; className?: string }) {
  return <svg className={className} width="32" height="32" viewBox="0 0 32 32" fill="none" stroke="currentColor"
    strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {kind === 'doctor' ? <><path d="M6 5v9a7 7 0 0 0 14 0V5M4 5h4m10 0h4M13 21v2a5 5 0 0 0 10 0v-4"/><circle cx="23" cy="16" r="3"/></>
      : kind === 'pharmacy' ? <><path d="M4 13h24L25 5H7L4 13Zm2 0v14h20V13M12 27v-9h8v9M16 7v4m-2-2h4"/><path d="M4 13c0 3 5 3 6 0 1 3 5 3 6 0 1 3 5 3 6 0 1 3 6 3 6 0"/></>
      : kind === 'medicine' ? <><path d="M8 24a6.5 6.5 0 0 1 0-9.2l7-7a6.5 6.5 0 0 1 9.2 9.2l-7 7a6.5 6.5 0 0 1-9.2 0ZM11.5 11.3l9.2 9.2"/><path d="M7 7h5M9.5 4.5v5"/></>
      : kind === 'search' ? <><circle cx="14" cy="14" r="8"/><path d="m20 20 7 7"/></>
      : kind === 'pin' ? <><path d="M25 12c0 7-9 15-9 15S7 19 7 12a9 9 0 0 1 18 0Z"/><circle cx="16" cy="12" r="3"/></>
      : kind === 'shield' ? <><path d="m16 4 10 4v8c0 6-10 12-10 12S6 22 6 16V8l10-4Z"/><path d="m11 16 3 3 7-7"/></>
      : kind === 'person' ? <><circle cx="16" cy="11" r="5"/><path d="M6 27v-3a7 7 0 0 1 7-7h6a7 7 0 0 1 7 7v3"/></>
      : <><path d="M16 27S4 20 4 11a7 7 0 0 1 12-4 7 7 0 0 1 12 4c0 9-12 16-12 16Z"/><path d="M8 15h4l2-4 3 8 2-4h5"/></>}
  </svg>;
}

const services = [
  { kind: 'doctor', href: '/doctors', title: 'Find a doctor', detail: 'Explore approved doctors and their practice locations.', action: 'Explore doctors' },
  { kind: 'pharmacy', href: '/pharmacies', title: 'Find a pharmacy', detail: 'Discover participating pharmacies and where to find them.', action: 'Explore pharmacies' },
  { kind: 'medicine', href: '/medicine-offers', title: 'Find medicines', detail: 'Compare published pharmacy prices and current availability.', action: 'Explore medicines' },
] as const;

export function CareHome() {
  return <main id="main-content" className="landing care-landing">
    <CareHero />
    <section id="care-services" className="care-section" aria-labelledby="care-services-title">
      <div className="care-section-heading">
        <div><p className="eyebrow">Your care, your choice</p><h2 id="care-services-title">What care do you need?</h2></div>
        <p>Find the right place to start, all in one place.</p>
      </div>
      <div className="care-service-grid">
        {services.map(service => <a key={service.kind} className={`care-discovery-card care-discovery-${service.kind}`} href={service.href}>
          <div className="care-card-top"><span className="care-service-icon"><CareIcon kind={service.kind} /></span><span className="care-card-arrow"><span className="care-arrow" /></span></div>
          <div><h3>{service.title}</h3><p>{service.detail}</p></div>
          <span className="care-card-action">{service.action}</span>
        </a>)}
      </div>
    </section>
    <section className="care-journey" aria-labelledby="care-journey-title">
      <div className="care-journey-intro">
        <span className="care-journey-icon"><CareIcon kind="heart" /></span>
        <p className="eyebrow">Built around your needs</p>
        <h2 id="care-journey-title">Care, made a little simpler.</h2>
        <p>Start with what you need, make an informed choice, and plan your next visit.</p>
      </div>
      <ol className="care-journey-steps">
        <li><span className="care-step-icon"><CareIcon kind="search" /></span><div><h3>01 · Explore</h3><p>Search for doctors, pharmacies or medicine listings.</p></div></li>
        <li><span className="care-step-icon"><CareIcon kind="shield" /></span><div><h3>02 · Compare</h3><p>Review available listing details and medicine prices.</p></div></li>
        <li><span className="care-step-icon"><CareIcon kind="pin" /></span><div><h3>03 · Plan your visit</h3><p>Use the recorded locations and confirm details with the provider.</p></div></li>
      </ol>
    </section>
    <section className="care-section care-professionals" aria-labelledby="care-professionals-title">
      <div className="care-section-heading"><div><p className="eyebrow">For healthcare professionals</p><h2 id="care-professionals-title">Partner with Sheba-Care.</h2></div><p>Access your provider workspace or apply to join.</p></div>
      <div className="care-provider-grid">
        <a href="/home/doctor"><span className="care-service-icon"><CareIcon kind="doctor" /></span><span><strong>Doctor portal</strong><small>Provider registration and access</small></span><span className="care-card-arrow"><span className="care-arrow" /></span></a>
        <a href="/home/pharmacy"><span className="care-service-icon"><CareIcon kind="pharmacy" /></span><span><strong>Pharmacy portal</strong><small>Inventory and provider access</small></span><span className="care-card-arrow"><span className="care-arrow" /></span></a>
      </div>
    </section>
    <footer className="care-footer">
      <div><a className="brand" href="/"><img src="/sheba-mark.svg" alt="" width="32" height="32" />Sheba-Care</a><p>Connecting You to Care.</p></div>
      <p className="care-footer-note">{import.meta.env.VITE_SHEBA_BACKEND_ORIGIN ? "Academic prototype. Fictional listings only; not for healthcare decisions or real payments. Use test data only." : "A healthcare access platform. Information on listings is not medical advice. Confirm availability with the provider."}</p>
      <a className="text-link care-back-top" href="#main-content">Back to top <span aria-hidden="true">↑</span></a>
    </footer>
  </main>;
}
