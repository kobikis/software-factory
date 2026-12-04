import { BrainView } from "./brain-view";

export const dynamic = "force-dynamic";

export default function BrainIndexPage() {
  return (
    <main>
      <BrainView segments={[]} />
    </main>
  );
}
