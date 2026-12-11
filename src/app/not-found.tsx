import Link from "next/link";
import { HugeiconsIcon } from "@hugeicons/react";
import { Home01Icon } from "@hugeicons/core-free-icons";

export default function NotFound() {
  return (
    <main className="nf-page">
      <div className="nf-stack">
        <span className="nf-logo">
          <svg aria-hidden="true" viewBox="0 0 512 512" width="36" height="36">
            <path
              fill="currentColor"
              d="m256 0c-141.38 0-256 114.62-256 256s114.62 256 256 256 256-114.62 256-256-114.62-256-256-256zm0 375.36a119.36 119.36 0 1 1 119.36-119.36 119.36 119.36 0 0 1 -119.36 119.36z"
            />
          </svg>
        </span>
        <h1 className="nf-code">404</h1>
        <Link href="/" className="nf-home">
          <HugeiconsIcon
            icon={Home01Icon}
            size={15}
            strokeWidth={1.8}
            primaryColor="currentColor"
          />
          Go to home
        </Link>
      </div>
    </main>
  );
}
