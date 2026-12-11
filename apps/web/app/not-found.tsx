import Link from "next/link";

export default function NotFound() {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-3 px-4 text-center">
      <h1 className="text-xl font-semibold text-zinc-900">Page not found</h1>
      <Link href="/" className="text-sm text-zinc-600 underline underline-offset-4">
        Back to your documents
      </Link>
    </div>
  );
}
