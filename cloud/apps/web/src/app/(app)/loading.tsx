import { WorkspaceHeaderLoading } from "@/components/app/workspace-header";

/**
 * The fallback for a section without its own loading file: the header pill
 * and an empty page, so it can't draw the wrong page's shape. Each section
 * draws its own frame in its own loading.tsx.
 */
export default function AppLoading() {
  return (
    <div aria-busy="true" className="min-h-0 flex-1">
      <WorkspaceHeaderLoading />
    </div>
  );
}
