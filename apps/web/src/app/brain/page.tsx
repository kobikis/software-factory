import Link from "next/link";
import { BrainView } from "./brain-view";

export const dynamic = "force-dynamic";

export default function BrainIndexPage() {
  return (
    <main>
      <p>
        <Link href="/">← Orders</Link>
      </p>
      <BrainView segments={[]} />
    </main>
  );
}
