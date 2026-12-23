import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { FirstDeploymentProgress } from "@/components/semantic-draft/first-deployment-progress";
import { LiveDataNotice } from "./live-data-notice";

describe("no-data copy", () => {
  it("offers connecting or uploading, not only ClickHouse", () => {
    const html = renderToStaticMarkup(<LiveDataNotice canConfigure />);
    expect(html).toContain("Connect ClickHouse or upload CSV files");
    expect(html).toContain('href="/onboarding/clickhouse"');
    expect(html).not.toContain(">Connect ClickHouse<");
  });

  it("names the first deployment step neutrally", () => {
    const html = renderToStaticMarkup(<FirstDeploymentProgress hasDatasets={false} tables={3} />);
    expect(html).toContain("Add your data");
    expect(html).not.toContain("Connect ClickHouse");
  });
});
