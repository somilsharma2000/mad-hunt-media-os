// Not-found boundary (Run25-E). A wrong/old deep link must say so
// plainly and offer the way home — not a blank shell or a fake record.

import Link from "next/link";

export default function NotFound() {
  return (
    <main className="mh-boundary">
      <h1>This page does not exist</h1>
      <p>
        The link may be old, mistyped, or point to something that was
        removed. Nothing was changed by opening it.
      </p>
      <div className="mh-boundary-actions">
        <Link className="mh-btn mh-btn-primary" href="/">
          Go to workspace home
        </Link>
      </div>
    </main>
  );
}
