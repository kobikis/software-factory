import Link from "next/link";
import { BrainView } from "../brain-view";

export const dynamic = "force-dynamic";

export default async function BrainPathPage({ params }: PageProps<"/brain/[...path]">) {
  const { path } = await params;
  return (
    <main>
      <p>
        <Link href="/">← Orders</Link>
      </p>
      <BrainView segments={path} />
    </main>
  );
}
