import { useEffect } from "react";
import {
  useFetcher,
  useLoaderData,
  useLocation,
} from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import {
  approvePreviewCandidate,
  getPreviewJobsForAdmin,
  markPreviewJobFailed,
  rerunPreviewJob,
  skipPreviewCandidate,
} from "../artwork-preview.server";
import { authenticate } from "../shopify.server";

export const loader = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  const jobs = await getPreviewJobsForAdmin(session.shop);

  return Response.json({ jobs });
};

export const action = async ({ request }) => {
  const { admin } = await authenticate.admin(request);
  const formData = await request.formData();
  const intent = formData.get("intent");

  try {
    if (intent === "approve") {
      await approvePreviewCandidate({
        admin,
        candidateId: formValue(formData, "candidateId"),
      });
      return Response.json({ ok: true, message: "Preview approved." });
    }

    if (intent === "skip") {
      await skipPreviewCandidate({
        admin,
        candidateId: formValue(formData, "candidateId"),
      });
      return Response.json({ ok: true, message: "Preview skipped." });
    }

    if (intent === "rerun") {
      await rerunPreviewJob(formValue(formData, "jobId"));
      return Response.json({ ok: true, message: "Preview job queued." });
    }

    if (intent === "fail") {
      await markPreviewJobFailed(formValue(formData, "jobId"));
      return Response.json({ ok: true, message: "Preview job marked failed." });
    }

    return Response.json(
      { ok: false, error: "Unsupported preview action" },
      { status: 400 },
    );
  } catch (error) {
    console.error("Preview admin action failed", error);
    return Response.json(
      { ok: false, error: error.message || "Preview action failed" },
      { status: 500 },
    );
  }
};

export default function ArtworkPreviewsPage() {
  const { jobs } = useLoaderData();
  const fetcher = useFetcher();
  const location = useLocation();
  const shopify = useAppBridge();
  const isSubmitting = fetcher.state !== "idle";
  const errorMessage = fetcher.data?.ok === false ? fetcher.data.error : "";

  useEffect(() => {
    if (fetcher.data?.ok) {
      shopify.toast.show(fetcher.data.message || "Preview updated");
    }
  }, [fetcher.data, shopify]);

  const submitAction = (intent, values) => {
    const formData = new FormData();
    formData.set("intent", intent);
    Object.entries(values).forEach(([key, value]) => {
      formData.set(key, value);
    });
    fetcher.submit(formData, {
      method: "post",
      action: `${location.pathname}${location.search}`,
    });
  };

  return (
    <s-page heading="Artwork previews">
      <s-section heading="Preview generation jobs">
        <s-paragraph>
          Review cutouts flagged for the wrong color, clipped edges, or neighboring products.
        </s-paragraph>

        {errorMessage ? <s-banner tone="critical">{errorMessage}</s-banner> : null}

        {jobs.length === 0 ? (
          <s-banner tone="info">No preview jobs have been created yet.</s-banner>
        ) : (
          <div style={{ display: "grid", gap: "1rem" }}>
            {jobs.map((job) => (
              <div key={job.id} style={jobCardStyle}>
                <div style={jobHeaderStyle}>
                  <div>
                    <strong>{job.artworkFileName || job.productId}</strong>
                    <div style={mutedStyle}>{job.productId}</div>
                  </div>
                  <span style={statusStyle}>{job.status}</span>
                </div>

                {job.error ? (
                  <s-banner tone="critical">{job.error}</s-banner>
                ) : null}

                <div style={actionRowStyle}>
                  <s-button
                    variant="secondary"
                    disabled={isSubmitting}
                    onClick={() => submitAction("rerun", { jobId: job.id })}
                  >
                    Rerun
                  </s-button>
                  <s-button
                    variant="secondary"
                    disabled={isSubmitting}
                    onClick={() => submitAction("fail", { jobId: job.id })}
                  >
                    Mark failed
                  </s-button>
                </div>

                {job.candidates.length ? (
                  <div style={{ overflowX: "auto" }}>
                    <table style={tableStyle}>
                      <thead>
                        <tr>
                          <th style={cellHeaderStyle}>Preview</th>
                          <th style={cellHeaderStyle}>Target</th>
                          <th style={cellHeaderStyle}>Detection confidence</th>
                          <th style={cellHeaderStyle}>Status</th>
                          <th style={cellHeaderStyle}>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {job.candidates.map((candidate) => (
                          <PreviewCandidateRow
                            key={candidate.id}
                            candidate={candidate}
                            isSubmitting={isSubmitting}
                            submitAction={submitAction}
                          />
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <s-paragraph>No candidates have been generated.</s-paragraph>
                )}
              </div>
            ))}
          </div>
        )}
      </s-section>
    </s-page>
  );
}

function PreviewCandidateRow({ candidate, isSubmitting, submitAction }) {
  const metadata = parseCandidateJson(candidate.candidateJson);
  const reviewReasons = Array.isArray(metadata?.reviewReasons)
    ? metadata.reviewReasons.filter(Boolean)
    : [];
  const segmentationStatus = metadata?.segmentation?.status;
  const verification = metadata?.verification;

  return (
    <tr>
      <td style={cellStyle}>
        {candidate.imageUrl ? (
          <img
            src={candidate.imageUrl}
            alt={candidate.itemDescription || "Preview"}
            style={previewImageStyle}
          />
        ) : (
          <span style={mutedStyle}>No crop</span>
        )}
      </td>
      <td style={cellStyle}>
        <strong>{candidate.itemDescription || "Unknown item"}</strong>
        <div style={mutedStyle}>
          Item {candidate.itemId || "n/a"} · Color{" "}
          {candidate.itemColor || "n/a"}{" "}
          {candidate.itemColorDescription
            ? `(${candidate.itemColorDescription})`
            : ""}
        </div>
        <div style={mutedStyle}>Page {candidate.sourcePage || "n/a"}</div>
        {segmentationStatus ? (
          <div style={mutedStyle}>Segmentation: {segmentationStatus}</div>
        ) : null}
        {verification ? (
          <s-badge tone={verification.status === "PASSED" ? "success" : "warning"}>
            {verification.status === "PASSED" ? "Cutout verified" : "Check cutout"}
          </s-badge>
        ) : null}
        {reviewReasons.length ? (
          <ul style={reasonListStyle}>
            {reviewReasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        ) : null}
      </td>
      <td style={cellStyle}>
        {typeof candidate.confidence === "number"
          ? `${Math.round(candidate.confidence * 100)}%`
          : "n/a"}
      </td>
      <td style={cellStyle}>{candidate.status}</td>
      <td style={cellStyle}>
        <div style={actionRowStyle}>
          <s-button
            variant="primary"
            disabled={isSubmitting || !candidate.imageUrl}
            onClick={() =>
              submitAction("approve", {
                candidateId: candidate.id,
              })
            }
          >
            Approve
          </s-button>
          <s-button
            variant="secondary"
            disabled={isSubmitting}
            onClick={() =>
              submitAction("skip", {
                candidateId: candidate.id,
              })
            }
          >
            Skip
          </s-button>
        </div>
      </td>
    </tr>
  );
}

function parseCandidateJson(value) {
  if (typeof value !== "string" || !value.trim()) {
    return null;
  }

  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function formValue(formData, key) {
  const value = formData.get(key);
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${key} is required`);
  }
  return value;
}

const jobCardStyle = {
  border: "1px solid #d9d9d9",
  borderRadius: "12px",
  padding: "1rem",
  background: "#fff",
};

const jobHeaderStyle = {
  display: "flex",
  justifyContent: "space-between",
  gap: "1rem",
  alignItems: "flex-start",
  marginBottom: "0.75rem",
};

const statusStyle = {
  border: "1px solid #d9d9d9",
  borderRadius: "999px",
  padding: "0.2rem 0.6rem",
  fontSize: "0.8rem",
};

const actionRowStyle = {
  display: "flex",
  flexWrap: "wrap",
  gap: "0.5rem",
};

const tableStyle = {
  width: "100%",
  borderCollapse: "collapse",
  marginTop: "1rem",
};

const cellHeaderStyle = {
  textAlign: "left",
  borderBottom: "1px solid #d9d9d9",
  padding: "0.5rem",
};

const cellStyle = {
  borderBottom: "1px solid #ececec",
  padding: "0.5rem",
  verticalAlign: "top",
};

const mutedStyle = {
  color: "#6f6f6f",
  fontSize: "0.85rem",
};

const reasonListStyle = {
  margin: "0.4rem 0 0",
  paddingLeft: "1rem",
  color: "#8a6116",
  fontSize: "0.85rem",
};

const previewImageStyle = {
  width: "96px",
  height: "96px",
  objectFit: "contain",
  border: "1px solid #e5e5e5",
  borderRadius: "8px",
  background: "#f7f7f7",
};
