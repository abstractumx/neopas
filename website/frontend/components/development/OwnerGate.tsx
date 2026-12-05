// The owner's gate in front of /development: the passphrase form, the "not set up" notice and
// the sign-out button. Plain HTML forms: they work without JavaScript and ship none.
import { dev } from "../../messages.development";

type ErrorCode = keyof typeof dev.errors;

// `code` comes from the address (?error=...): only a message of our own is ever looked up, so a
// name every object inherits ("__proto__", "constructor") gets the generic one.
const gateError = (code: string): string => (Object.hasOwn(dev.errors, code) ? dev.errors[code as ErrorCode] : dev.errors.generic);

function GateShell({ children }: { children: React.ReactNode }) {
  return (
    <main id="main" className="page page--narrow">
      <div className="stack hero dev-gate">
        <h1 className="heading">{dev.title}</h1>
        {children}
      </div>
    </main>
  );
}

export function OwnerLogin({ error }: { error?: string }) {
  return (
    <GateShell>
      <p className="muted">{dev.gateIntro}</p>
      {error ? <p className="notice notice--error" role="alert">{gateError(error)}</p> : null}
      <form method="post" action="/api/development/login">
        <label className="field-label label" htmlFor="owner-passphrase">{dev.passphrase}</label>
        <div className="field-row">
          <input id="owner-passphrase" className="input" type="password" name="passphrase" autoComplete="current-password" required />
          <button type="submit" className="btn btn--primary">{dev.open}</button>
        </div>
      </form>
    </GateShell>
  );
}

/**
 * The gate is not set up: one plain line and nothing else. What is missing and how to fix it is
 * in the server log and in the README, not here, where any visitor could read it.
 */
export function OwnerNotSetUp() {
  return (
    <GateShell>
      <p className="notice">{dev.notSetUp}</p>
    </GateShell>
  );
}

export function OwnerSignOut() {
  return (
    <form method="post" action="/api/development/logout">
      <button type="submit" className="btn btn--quiet">{dev.signOut}</button>
    </form>
  );
}
