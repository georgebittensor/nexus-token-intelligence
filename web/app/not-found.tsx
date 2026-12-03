import Link from "next/link";

export default function NotFound() {
  return (
    <div className="mx-auto mt-20 max-w-lg text-center">
      <p className="font-mono text-xs uppercase tracking-[0.2em] text-amber">404</p>
      <h1 className="mt-3 text-2xl font-semibold">Page not found</h1>
      <Link href="/" className="mt-6 inline-block text-cyan underline">Back to search</Link>
    </div>
  );
}
