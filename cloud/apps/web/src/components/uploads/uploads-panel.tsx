"use client";

import type { UploadAvailability } from "@/lib/uploads/availability";
import { ErrorNotice } from "@/components/ui/error-notice";
import { CsvUploader } from "./csv-uploader";
import { DataHandlingNote } from "./data-handling-note";
import { UploadedFileList } from "./uploaded-file-list";
import type { UploadsController } from "./use-uploads";

/** The uploader, the project's files and the data-handling note; shared by onboarding and Settings. */
export function UploadsPanel({
  uploads,
  availability,
}: {
  uploads: UploadsController;
  availability: UploadAvailability;
}) {
  return (
    <div className="space-y-5">
      {uploads.loadError ? (
        <ErrorNotice message={uploads.loadError} onRetry={() => void uploads.refresh()} />
      ) : null}
      <UploadedFileList uploads={uploads} />
      <CsvUploader uploads={uploads} limits={availability.limits} />
      <DataHandlingNote region={availability.region} />
    </div>
  );
}
