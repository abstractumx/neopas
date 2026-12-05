// Sign-in, sign-up and password forms. Plain HTML forms posting to /api/auth/*: they work
// without JavaScript and ship none.
import Link from "next/link";
import { m } from "../../messages";
import { MAX_NAME, MAX_PASSWORD, MIN_PASSWORD } from "@shared/validation";
import type { OAuthProvider } from "@shared/types";

type ErrorCode = keyof typeof m.auth.errors;

export function authError(code: string): string {
  return code in m.auth.errors ? m.auth.errors[code as ErrorCode] : m.auth.errors.generic;
}

export function AuthShell({ title, intro, error, notice, children }: { title: string; intro?: string; error?: string; notice?: string; children?: React.ReactNode }) {
  return (
    <main id="main" className="page page--narrow">
      <div className="stack hero">
        <h1 className="heading">{title}</h1>
        {intro ? <p className="muted">{intro}</p> : null}
        {notice ? <p className="notice notice--ok" role="status">{notice}</p> : null}
        {error ? <p className="notice notice--error" role="alert">{authError(error)}</p> : null}
        {children}
      </div>
    </main>
  );
}

export function Field({ label, hint, ...input }: { label: string; hint?: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="field">
      <span className="field-label label">{label}</span>
      <input {...input} className={input.className ?? "input"} />
      {hint ? <span className="field__hint">{hint}</span> : null}
    </label>
  );
}

export function PasswordField({ label, fresh, name = "password" }: { label: string; fresh?: boolean; name?: string }) {
  return (
    <Field
      label={label}
      name={name}
      type="password"
      required
      maxLength={MAX_PASSWORD}
      minLength={fresh ? MIN_PASSWORD : undefined}
      autoComplete={fresh ? "new-password" : "current-password"}
      hint={fresh ? m.auth.passwordHint : undefined}
    />
  );
}

export function Consents({ age, marketing }: { age: boolean; marketing: boolean }) {
  return (
    <div>
      {age ? (
        <label className="check">
          <input type="checkbox" name="age_confirmed" required />
          <span>{m.auth.age}</span>
        </label>
      ) : null}
      <label className="check">
        <input type="checkbox" name="marketing_opt_in" defaultChecked={marketing} />
        <span>{m.auth.marketing}</span>
      </label>
    </div>
  );
}

// Brand marks, inline so no request leaves the site. Their colours are the providers' own
// (named tokens in tokens.css); the paths are the official marks and must not be altered.
function GoogleLogo() {
  return (
    <svg className="oauth-btn__logo" viewBox="0 0 48 48" aria-hidden="true">
      <path className="g-red" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path className="g-blue" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path className="g-yellow" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path className="g-green" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

function AppleLogo() {
  return (
    <svg className="oauth-btn__logo" viewBox="0 0 24 24" aria-hidden="true">
      <path fill="currentColor" d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701" />
    </svg>
  );
}

function OAuthButtons({ providers, next }: { providers: OAuthProvider[]; next: string }) {
  if (!providers.length) return null;
  const query = next && next !== "/" ? `?next=${encodeURIComponent(next)}` : "";
  return (
    <>
      <div className="oauth">
        {providers.map((p) => (
          // A full navigation to a route handler, so a plain anchor rather than a client-side Link.
          <a key={p} className={`oauth-btn oauth-btn--${p}`} href={`/api/auth/oauth/${p}${query}`}>
            {p === "google" ? <GoogleLogo /> : <AppleLogo />}
            <span>{p === "google" ? m.auth.google : m.auth.apple}</span>
          </a>
        ))}
      </div>
      <p className="or"><span>{m.auth.or}</span></p>
    </>
  );
}

const withNext = (path: string, next: string) => (next && next !== "/" ? `${path}?next=${encodeURIComponent(next)}` : path);

export function LoginForm({ providers, next }: { providers: OAuthProvider[]; next: string }) {
  return (
    <>
      <OAuthButtons providers={providers} next={next} />
      <form method="post" action="/api/auth/login" className="form">
        <input type="hidden" name="next" value={next} />
        <Field label={m.auth.email} name="email" type="email" required autoComplete="username" inputMode="email" maxLength={254} />
        <PasswordField label={m.auth.password} />
        <button type="submit" className="btn btn--primary btn--block">{m.auth.signInButton}</button>
      </form>
      <p className="auth-links">
        <Link href="/forgot">{m.auth.forgotLink}</Link>
        <Link href={withNext("/signup", next)}>{m.auth.toSignUp}</Link>
      </p>
    </>
  );
}

export function SignupForm({ providers, next, email = true }: { providers: OAuthProvider[]; next: string; email?: boolean }) {
  // A live site that cannot send the confirmation e-mail must not take sign-ups it cannot finish.
  if (!email) {
    return (
      <>
        <OAuthButtons providers={providers} next={next} />
        <p className="notice">{m.auth.emailSignupOff}</p>
        <p className="auth-links"><Link href={withNext("/login", next)}>{m.auth.toSignIn}</Link></p>
      </>
    );
  }
  return (
    <>
      <OAuthButtons providers={providers} next={next} />
      <form method="post" action="/api/auth/signup" className="form">
        <input type="hidden" name="next" value={next} />
        <Field label={m.auth.name} name="name" required autoComplete="name" maxLength={MAX_NAME} />
        <Field label={m.auth.email} name="email" type="email" required autoComplete="username" inputMode="email" maxLength={254} />
        <PasswordField label={m.auth.password} fresh />
        <Consents age marketing={false} />
        <p className="fineprint fineprint--left">
          {m.auth.legalLead} <Link href="/legal/terms">{m.legal.terms}</Link> · <Link href="/legal/privacy">{m.legal.privacy}</Link>
        </p>
        <button type="submit" className="btn btn--primary btn--block">{m.auth.signUpButton}</button>
      </form>
      <p className="auth-links">
        <Link href={withNext("/login", next)}>{m.auth.toSignIn}</Link>
      </p>
    </>
  );
}

export function ForgotForm() {
  return (
    <form method="post" action="/api/auth/forgot" className="form">
      <Field label={m.auth.email} name="email" type="email" required autoComplete="username" inputMode="email" maxLength={254} />
      <button type="submit" className="btn btn--primary btn--block">{m.auth.forgotButton}</button>
    </form>
  );
}

/** Used for both "choose a new password" (reset) and "confirm your e-mail" (verify). */
export function TokenForm({ action, token, label, button, fresh }: { action: string; token: string; label: string; button: string; fresh: boolean }) {
  return (
    <form method="post" action={action} className="form">
      <input type="hidden" name="token" value={token} />
      <PasswordField label={label} fresh={fresh} />
      <button type="submit" className="btn btn--primary btn--block">{button}</button>
    </form>
  );
}

/** The six-digit code from the confirmation e-mail, and a way to get a new one. */
export function CodeForm() {
  return (
    <>
      <form method="post" action="/api/auth/verify-code" className="form">
        <Field
          label={m.auth.codeLabel} name="code" required autoFocus autoComplete="one-time-code" inputMode="numeric"
          pattern="[0-9 ]{6,8}" maxLength={8} className="input input--code" hint={m.auth.codeHint}
        />
        <button type="submit" className="btn btn--primary btn--block">{m.auth.codeButton}</button>
      </form>
      <form method="post" action="/api/auth/resend" className="form">
        <button type="submit" className="btn btn--quiet btn--block">{m.auth.codeResend}</button>
      </form>
    </>
  );
}

export function CompleteForm({ next }: { next: string }) {
  return (
    <form method="post" action="/api/account/complete" className="form">
      <input type="hidden" name="next" value={next} />
      <Consents age marketing={false} />
      <button type="submit" className="btn btn--primary btn--block">{m.auth.completeButton}</button>
    </form>
  );
}
