import { AppShell } from "@/components/app-shell";
import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export default function Home() {
  return (
    <AppShell>
      <Card className="border-dashed">
        <CardHeader>
          <CardTitle>Waiting for this network</CardTitle>
          <CardDescription>
            Open SameAir on another device connected to this Wi-Fi.
          </CardDescription>
        </CardHeader>
      </Card>
    </AppShell>
  );
}
