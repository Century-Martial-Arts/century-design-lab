import { useEffect, useState } from "react";
import { useFetcher, useLoaderData } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import {
  getServiceMinimumRows,
  normalizeMinimumRows,
  seedMinimumsIfEmpty,
  syncServiceMinimumsMetafield,
  upsertServiceMinimumRows,
} from "../service-minimums.server";
import { authenticate } from "../shopify.server";

export const loader = async ({ request }) => {
  const { admin } = await authenticate.admin(request);
  const didSeed = await seedMinimumsIfEmpty();

  const minimums = await getServiceMinimumRows();

  if (didSeed) {
    await syncServiceMinimumsMetafield(admin, minimums);
  }

  return Response.json({ minimums });
};

export const action = async ({ request }) => {
  const { admin } = await authenticate.admin(request);

  const formData = await request.formData();
  const rowsJson = formData.get("rowsJson");

  if (typeof rowsJson !== "string" || rowsJson.trim().length === 0) {
    return Response.json(
      { ok: false, error: "rowsJson is required" },
      { status: 400 },
    );
  }

  let parsedRows;
  try {
    parsedRows = JSON.parse(rowsJson);
  } catch {
    return Response.json(
      { ok: false, error: "rowsJson must be valid JSON" },
      { status: 400 },
    );
  }

  const normalizedResult = normalizeMinimumRows(parsedRows);
  if (normalizedResult.error) {
    return Response.json(
      { ok: false, error: normalizedResult.error },
      { status: 400 },
    );
  }

  try {
    await upsertServiceMinimumRows(normalizedResult.rows);
    await syncServiceMinimumsMetafield(admin, normalizedResult.rows);

    return Response.json({
      ok: true,
      updatedCount: normalizedResult.rows.length,
    });
  } catch (error) {
    console.error("Failed to save service minimums", error);
    return Response.json(
      { ok: false, error: "Unexpected server error while saving minimums" },
      { status: 500 },
    );
  }
};

export default function MinimumsPage() {
  const { minimums } = useLoaderData();
  const fetcher = useFetcher();
  const shopify = useAppBridge();
  const [rows, setRows] = useState(() =>
    minimums.map(({ serviceId, minimumValue }) => ({
      serviceId,
      minimumValue,
    })),
  );
  const [editableIds, setEditableIds] = useState(() => new Set());

  const isSaving = fetcher.state !== "idle";
  const errorMessage = fetcher.data?.ok === false ? fetcher.data.error : "";
  const successMessage = fetcher.data?.ok ? "Minimums saved." : "";

  useEffect(() => {
    setRows(
      minimums.map(({ serviceId, minimumValue }) => ({
        serviceId,
        minimumValue,
      })),
    );
    setEditableIds(new Set());
  }, [minimums]);

  useEffect(() => {
    if (fetcher.data?.ok) {
      shopify.toast.show("Minimums saved");
      setEditableIds(new Set());
    }
  }, [fetcher.data, shopify]);

  const totalRows = rows.length;

  const toggleEditable = (serviceId) => {
    setEditableIds((previous) => {
      const next = new Set(previous);
      if (next.has(serviceId)) {
        next.delete(serviceId);
      } else {
        next.add(serviceId);
      }
      return next;
    });
  };

  const updateMinimumValue = (serviceId, nextValue) => {
    setRows((previousRows) =>
      previousRows.map((row) =>
        row.serviceId === serviceId ? { ...row, minimumValue: nextValue } : row,
      ),
    );
  };

  const saveAll = () => {
    const formData = new FormData();
    formData.set("rowsJson", JSON.stringify(rows));
    fetcher.submit(formData, { method: "post" });
  };

  return (
    <s-page heading="Minimums">
      <s-section heading="Custom service minimum values">
        <s-paragraph>
          Edit row values as needed and save all changes at once.
        </s-paragraph>
        <s-paragraph>{totalRows} services loaded.</s-paragraph>

        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr>
                <th style={cellHeaderStyle}>Service ID</th>
                <th style={cellHeaderStyle}>Minimum Value</th>
                <th style={cellHeaderStyle}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const isRowEditable = editableIds.has(row.serviceId);
                return (
                  <tr key={row.serviceId}>
                    <td style={cellStyle}>{row.serviceId}</td>
                    <td style={cellStyle}>
                      <input
                        type="number"
                        min={1}
                        step={1}
                        value={String(row.minimumValue)}
                        disabled={!isRowEditable}
                        onChange={(event) =>
                          updateMinimumValue(row.serviceId, event.target.value)
                        }
                        style={inputStyle}
                      />
                    </td>
                    <td style={cellStyle}>
                      <s-button
                        variant="secondary"
                        onClick={() => toggleEditable(row.serviceId)}
                      >
                        {isRowEditable ? "Lock" : "Edit"}
                      </s-button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {errorMessage ? (
          <s-banner tone="critical">{errorMessage}</s-banner>
        ) : null}
        {successMessage ? (
          <s-banner tone="success">{successMessage}</s-banner>
        ) : null}

        <div style={{ marginTop: "1rem" }}>
          <s-button
            variant="primary"
            onClick={saveAll}
            {...(isSaving ? { loading: true } : {})}
          >
            Save
          </s-button>
        </div>
      </s-section>
    </s-page>
  );
}

const cellHeaderStyle = {
  textAlign: "left",
  borderBottom: "1px solid #d9d9d9",
  padding: "0.5rem",
};

const cellStyle = {
  borderBottom: "1px solid #ececec",
  padding: "0.5rem",
};

const inputStyle = {
  width: "100%",
  minWidth: "120px",
};
