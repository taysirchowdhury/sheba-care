import { Component, useEffect, useState, type ReactNode } from 'react';

export function PageLoading({ message = 'Opening your page…' }: { message?: string }) {
  return <main id="main-content" className="page-loading">
    <p role="status" className="page-loading-label">{message}</p>
    <div className="page-loading-placeholder" aria-hidden="true">
      <span className="page-loading-title" />
      <span />
      <span />
      <div className="page-loading-grid"><i /><i /><i /></div>
    </div>
  </main>;
}

const noticeDelayMs = 2500;

// The public content remains available while the server is starting. Do not
// expose account controls or pretend the visitor is signed out until verified.
export function SessionConnectionNotice({ pending, error, retry }: {
  pending: boolean;
  error: string;
  retry: () => void;
}) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!pending) return;
    const timer = window.setTimeout(() => setSlow(true), noticeDelayMs);
    return () => window.clearTimeout(timer);
  }, [pending]);
  if (error) return <aside className="session-connection" aria-label="Server connection">
    <p role="alert">Account services are temporarily unavailable. You can still browse public pages. {error}</p>
    <button type="button" className="button secondary" onClick={retry}>Retry connection</button>
  </aside>;
  if (!pending || !slow) return null;
  return <aside className="session-connection" aria-label="Server connection">
    <p role="status">Connecting to the server… You can browse while account services become available.</p>
  </aside>;
}

// A failed feature download should not remove the public navigation. Reloading
// requests the current deployment instead of retrying a stale hashed asset.
export class RouteBoundary extends Component<{ children: ReactNode; ancillary?: boolean }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (!this.state.failed) return this.props.children;
    if (this.props.ancillary) return <aside className="session-connection" aria-label="Assistant connection">
      <p role="alert">The support assistant could not open.</p>
      <button className="button secondary" onClick={() => window.location.reload()}>Reload page</button>
    </aside>;
    return <main id="main-content" className="content-narrow">
      <h1>Unable to open this page</h1>
      <p role="alert">Please reload to try again.</p>
      <button className="button mt-4" onClick={() => window.location.reload()}>Reload page</button>
    </main>;
  }
}
