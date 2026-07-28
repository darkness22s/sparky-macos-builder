import { ArrowUpRight, LockKeyhole } from "lucide-react";
import { useState, type FormEvent } from "react";

export const DEMO_EMAIL = "demo@sparky.llc";
export const DEMO_PASSWORD = "sparky-demo";

interface DemoLoginProps {
  readonly onAuthenticated: () => void;
}

export function DemoLogin({ onAuthenticated }: DemoLoginProps) {
  const [email, setEmail] = useState(DEMO_EMAIL);
  const [password, setPassword] = useState(DEMO_PASSWORD);
  const [error, setError] = useState("");

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (email.trim().toLowerCase() !== DEMO_EMAIL || password !== DEMO_PASSWORD) {
      setError("Those credentials do not match the public demo account.");
      return;
    }
    onAuthenticated();
  };

  return (
    <main className="flex min-h-dvh items-center justify-center bg-background p-5 text-foreground">
      <section className="w-full max-w-md rounded-2xl border border-border bg-card p-7 shadow-xl sm:p-9">
        <div className="mb-7 flex items-center gap-3">
          <img
            className="size-10 object-contain"
            src={`${import.meta.env.BASE_URL}sparky-logo-small.svg`}
            alt="Sparky"
          />
          <div>
            <h1 className="text-xl font-semibold tracking-tight">Sparky demo</h1>
            <p className="text-sm text-muted-foreground">
              The real desktop renderer, with safe demo data
            </p>
          </div>
        </div>

        <div className="mb-6 rounded-xl border border-border bg-muted/45 p-4 text-sm">
          <p className="mb-3 flex items-center gap-2 font-medium">
            <LockKeyhole className="size-4" />
            Public demo credentials
          </p>
          <dl className="grid grid-cols-[76px_1fr] gap-y-1 font-mono text-xs">
            <dt className="text-muted-foreground">Email</dt>
            <dd>{DEMO_EMAIL}</dd>
            <dt className="text-muted-foreground">Password</dt>
            <dd>{DEMO_PASSWORD}</dd>
          </dl>
        </div>

        <form className="space-y-4" onSubmit={submit}>
          <label className="block text-sm font-medium">
            Email
            <input
              className="mt-2 h-11 w-full rounded-lg border border-input bg-background px-3 outline-none focus:ring-2 focus:ring-ring"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              autoComplete="username"
            />
          </label>
          <label className="block text-sm font-medium">
            Password
            <input
              className="mt-2 h-11 w-full rounded-lg border border-input bg-background px-3 outline-none focus:ring-2 focus:ring-ring"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="current-password"
              type="password"
            />
          </label>
          {error ? (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}
          <button
            className="flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-primary text-sm font-semibold text-primary-foreground"
            type="submit"
          >
            Open Sparky <ArrowUpRight className="size-4" />
          </button>
        </form>
      </section>
    </main>
  );
}
