"use client";

import { ErrorNotice } from "@/components/ui/error-notice";
import type { UploadAvailability } from "@/lib/uploads/availability";
import { UploadedFileList } from "./uploaded-file-list";
import { UploadsPanel } from "./uploads-panel";
import { useUploads } from "./use-uploads";

/** Settings › Connection for an upload project: its files, more files, and deletes. */
export function UploadedFilesSettings({
  availability,
}: {
  availability: UploadAvailability | null;
}) {
  const uploads = useUploads();
  return (
    <div className="space-y-5">
      {availability ? (
        <UploadsPanel uploads={uploads} availability={availability} />
      ) : (
        <>
          {uploads.loadError ? (
            <ErrorNotice message={uploads.loadError} onRetry={() => void uploads.refresh()} />
          ) : null}
          <UploadedFileList uploads={uploads} />
        </>
      )}
    </div>
  );
}
