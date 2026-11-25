import { AppShell } from "@/components/app-shell";
import { BoardTabs } from "@/components/board-tabs";

export default function Home() {
  return (
    <AppShell>
      <BoardTabs />
    </AppShell>
  );
}
