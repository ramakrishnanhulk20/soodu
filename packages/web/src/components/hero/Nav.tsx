import Link from "next/link";
import { Mark } from "./Mark";

export function Nav() {
  return (
    <nav className="hero-nav" aria-label="Main">
      <div className="hero-brand">
        <Mark />
        <span className="hero-wordmark face-display">Soodu</span>
      </div>
      <div className="hero-nav-right">
        <a className="hero-nav-link" href="#how">
          How it works
        </a>
        <a className="hero-nav-link" href="#island">
          Shared island
        </a>
        <a className="hero-nav-link" href="#verify">
          Verify
        </a>
        <Link className="hero-nav-link" href="/docs" prefetch={false}>
          Docs
        </Link>
        <Link className="btn btn-small" href="/play" prefetch={false}>
          Launch app
        </Link>
      </div>
    </nav>
  );
}
