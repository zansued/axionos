import { ReactNode } from "react";
import { useRoleBasedExperience } from "@/hooks/useRoleBasedExperience";
import { canAccessSurface } from "@/lib/permissions";
import { AccessDenied } from "@/components/AccessDenied";
import { AppLayout } from "@/components/AppLayout";

interface SurfaceGuardProps {
  surface: "workspace" | "platform";
  children: ReactNode;
}

export function SurfaceGuard({ surface, children }: SurfaceGuardProps) {
  const { canonicalRole, orgLoading } = useRoleBasedExperience();

  if (orgLoading) {
    return (
      <AppLayout>
        <div className="flex min-h-[50vh] items-center justify-center">
          <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
        </div>
      </AppLayout>
    );
  }

  const allowed = canAccessSurface(canonicalRole, surface);

  if (!allowed) {
    return (
      <AppLayout>
        <AccessDenied surface={surface} />
      </AppLayout>
    );
  }

  return <>{children}</>;
}
