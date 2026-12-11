"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { PASSWORD_MIN_LENGTH, type User } from "@sourced/shared";
import { ApiError, api } from "@/lib/api";
import { Spinner } from "@/components/icons";

function Field({
  id,
  label,
  error,
  hint,
  ...input
}: React.InputHTMLAttributes<HTMLInputElement> & {
  id: string;
  label: string;
  error?: string;
  hint?: string;
}) {
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined;
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium text-zinc-800">
        {label}
      </label>
      <input
        id={id}
        name={id}
        aria-invalid={Boolean(error)}
        aria-describedby={describedBy}
        className={`mt-1.5 h-10 w-full rounded-lg border px-3 text-sm outline-none transition focus:border-zinc-500 ${
          error ? "border-red-400" : "border-zinc-300"
        }`}
        {...input}
      />
      {error ? (
        <p id={`${id}-error`} className="mt-1.5 text-[13px] text-red-600">
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="mt-1.5 text-[13px] text-zinc-500">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

function Form({ mode }: { mode: "login" | "signup" }) {
  const router = useRouter();
  const params = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Already signed in: go straight to the app.
  useEffect(() => {
    api
      .get<{ user: User }>("/api/auth/me")
      .then(() => router.replace("/"))
      .catch(() => {});
  }, [router]);

  const signup = mode === "signup";

  return (
    <form
      noValidate
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        setFields({});
        try {
          await api.post(`/api/auth/${mode}`, { email, password });
          router.replace("/");
          router.refresh();
        } catch (err) {
          setBusy(false);
          if (err instanceof ApiError && Object.keys(err.fields).length > 0) setFields(err.fields);
          else setError(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
        }
      }}
    >
      <h1 className="text-xl font-semibold tracking-tight text-zinc-900">
        {signup ? "Create your account" : "Welcome back"}
      </h1>
      <p className="mt-1 text-sm text-zinc-500">
        {signup ? "Your documents stay private to your account." : "Log in to your documents."}
      </p>

      {params.get("deleted") && (
        <p className="mt-4 rounded-lg bg-zinc-100 px-3 py-2 text-sm text-zinc-700" role="status">
          Your account and all of its data were deleted.
        </p>
      )}

      <div className="mt-6 space-y-4">
        <Field
          id="email"
          label="Email"
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          error={fields.email}
        />
        <Field
          id="password"
          label="Password"
          type="password"
          autoComplete={signup ? "new-password" : "current-password"}
          required
          minLength={signup ? PASSWORD_MIN_LENGTH : undefined}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          error={fields.password}
          hint={signup ? `At least ${PASSWORD_MIN_LENGTH} characters.` : undefined}
        />
      </div>

      {error && (
        <p className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
          {error}
        </p>
      )}

      <button
        type="submit"
        disabled={busy}
        className="mt-6 inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-ink text-sm font-medium text-white transition hover:bg-zinc-700 disabled:bg-zinc-400"
      >
        {busy && <Spinner />}
        {signup ? "Create account" : "Log in"}
      </button>

      <p className="mt-5 text-center text-sm text-zinc-500">
        {signup ? "Already have an account? " : "New here? "}
        <Link
          href={signup ? "/login" : "/signup"}
          className="font-medium text-zinc-900 underline underline-offset-4"
        >
          {signup ? "Log in" : "Create an account"}
        </Link>
      </p>
    </form>
  );
}

export function AuthForm({ mode }: { mode: "login" | "signup" }) {
  return (
    <Suspense>
      <Form mode={mode} />
    </Suspense>
  );
}
