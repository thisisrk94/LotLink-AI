import { FileSpreadsheet, FileText } from 'lucide-react';
import type { DocumentRecord } from '../../server/types.ts';
import { formatDate, formatInr, getDocumentCategoryLabel } from '../utils/reconcileClient.ts';

interface Props {
  doc: DocumentRecord;
  highlightFieldKey?: string;
}

export function DocumentSheetPreview({ doc, highlightFieldKey }: Props) {
  // Real user-uploaded image
  if (doc.previewDataUrl && doc.mimeType.startsWith('image/')) {
    return (
      <div className="bg-slate-100 rounded-lg border border-slate-200 overflow-hidden">
        <img
          src={doc.previewDataUrl}
          alt={doc.fileName}
          referrerPolicy="no-referrer"
          className="w-full max-h-[420px] object-contain bg-slate-900/5"
        />
      </div>
    );
  }

  // Real user-uploaded PDF
  if (doc.previewDataUrl && doc.mimeType === 'application/pdf') {
    return (
      <div className="bg-slate-100 rounded-lg border border-slate-200 overflow-hidden">
        <iframe
          src={doc.previewDataUrl}
          title={doc.fileName}
          className="w-full h-[380px] bg-white"
        />
      </div>
    );
  }

  // Real spreadsheet preview
  if (doc.parsedText) {
    const rows = doc.parsedText
      .split('\n')
      .filter((r) => r.trim().length > 0)
      .slice(0, 12);
    return (
      <div className="bg-white rounded-lg border border-slate-200 overflow-hidden">
        <div className="flex items-center gap-2 px-4 py-2.5 bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-700">
          <FileSpreadsheet className="h-4 w-4 text-teal-700" />
          <span className="truncate">{doc.fileName}</span>
          <span className="ml-auto text-slate-400 whitespace-nowrap">Parsed Table</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <tbody>
              {rows.map((row, rIdx) => {
                const cells = row.split(',');
                return (
                  <tr
                    key={rIdx}
                    className={
                      rIdx === 0
                        ? 'bg-slate-100 font-semibold text-slate-800 border-b border-slate-200'
                        : 'border-b border-slate-100 text-slate-700'
                    }
                  >
                    {cells.map((cell, cIdx) => (
                      <td key={cIdx} className="px-3 py-2 font-mono tabular-nums whitespace-nowrap">
                        {cell}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  // Clean synthetic source document sheet representation for built-in demo docs
  return (
    <div className="bg-white rounded-lg border border-slate-200 p-5 text-slate-800 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
      <div className="flex items-start justify-between gap-4 pb-3 border-b border-slate-200">
        <div>
          <p className="text-[11px] font-medium text-slate-500">
            {doc.isDemo ? 'Synthetic Demo Record' : 'Document Summary'}
          </p>
          <h4 className="text-sm font-semibold text-slate-900 mt-0.5">
            {getDocumentCategoryLabel(doc.category)}
          </h4>
        </div>
        <div className="text-right">
          <p className="font-mono text-xs font-semibold text-slate-900 tabular-nums">
            {doc.documentNumber || 'REF PENDING'}
          </p>
          <p className="text-xs text-slate-500 tabular-nums mt-0.5">{formatDate(doc.documentDate)}</p>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-x-4 gap-y-3 py-3.5 text-xs border-b border-slate-100">
        <div className={highlightFieldKey === 'supplierName' || highlightFieldKey === 'partyName' || highlightFieldKey === 'buyerName' ? 'bg-teal-50/70 p-1.5 -m-1.5 rounded' : ''}>
          <span className="text-slate-500 block">Counterparty</span>
          <span className="font-medium text-slate-900">{doc.partyName || '—'}</span>
        </div>
        <div className={highlightFieldKey === 'poNumber' ? 'bg-teal-50/70 p-1.5 -m-1.5 rounded' : ''}>
          <span className="text-slate-500 block">PO Reference</span>
          <span className="font-mono font-medium text-slate-900">{doc.poNumber || 'Not recorded'}</span>
        </div>
        <div className={`col-span-2 ${highlightFieldKey === 'materialDescription' ? 'bg-teal-50/70 p-1.5 -m-1.5 rounded' : ''}`}>
          <span className="text-slate-500 block">Material / Product Description</span>
          <span className="font-medium text-slate-900">{doc.materialDescription || '—'}</span>
        </div>
        {doc.category === 'production_register' &&
        (typeof doc.inputQuantity === 'number' ||
          typeof doc.finishedOutputQuantity === 'number' ||
          typeof doc.processBalanceQuantity === 'number') ? (
          <>
            <div className={highlightFieldKey === 'inputQuantity' ? 'bg-teal-50/70 p-1.5 -m-1.5 rounded' : ''}>
              <span className="text-slate-500 block">Input Material Issued</span>
              <span className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
                {typeof doc.inputQuantity === 'number' ? `${doc.inputQuantity} ${doc.inputUnit || doc.unit || 'kg'}` : '—'}
              </span>
            </div>
            <div className={highlightFieldKey === 'finishedOutputQuantity' ? 'bg-teal-50/70 p-1.5 -m-1.5 rounded' : ''}>
              <span className="text-slate-500 block">Finished Production Output</span>
              <span className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
                {typeof doc.finishedOutputQuantity === 'number'
                  ? `${doc.finishedOutputQuantity} ${doc.finishedOutputUnit || doc.unit || 'kg'}${typeof doc.finishedOutputCount === 'number' ? ` (${doc.finishedOutputCount} ${doc.finishedOutputCountUnit || 'pcs'})` : ''}`
                  : 'Review required'}
              </span>
            </div>
            <div className={highlightFieldKey === 'nominalUnitWeight' ? 'bg-teal-50/70 p-1.5 -m-1.5 rounded' : ''}>
              <span className="text-slate-500 block">Nominal Unit Weight</span>
              <span className="font-mono text-xs font-medium text-slate-900 tabular-nums">
                {typeof doc.nominalUnitWeight === 'number' ? `${doc.nominalUnitWeight} kg/pc` : '—'}
              </span>
            </div>
            <div className={highlightFieldKey === 'processBalanceQuantity' ? 'bg-teal-50/70 p-1.5 -m-1.5 rounded' : ''}>
              <span className="text-slate-500 block">Process Balance</span>
              <span className="font-mono text-xs font-medium text-amber-800 tabular-nums">
                {typeof doc.processBalanceQuantity === 'number'
                  ? `${doc.processBalanceQuantity} ${doc.processBalanceUnit || doc.unit || 'kg'} (pending review)`
                  : '—'}
              </span>
            </div>
          </>
        ) : doc.category === 'quality_inspection_report' &&
          (typeof doc.inspectedCount === 'number' ||
            typeof doc.acceptedCount === 'number' ||
            typeof doc.heldCount === 'number' ||
            typeof doc.inspectedWeight === 'number') ? (
          <>
            <div>
              <span className="text-slate-500 block">Presented for QC</span>
              <span className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
                {typeof doc.inspectedCount === 'number' ? `${doc.inspectedCount} ${doc.qcCountUnit || 'pcs'}` : '—'}
                {typeof doc.inspectedWeight === 'number' && (
                  <span className="block text-[11px] font-normal text-slate-600">
                    {doc.inspectedWeight} {doc.qcWeightUnit || 'kg'}{doc.qcWeightIsNominal ? ' nominal' : ''}
                  </span>
                )}
              </span>
            </div>
            <div>
              <span className="text-slate-500 block">Accepted / Cleared</span>
              <span className="font-mono text-sm font-semibold text-emerald-700 tabular-nums">
                {typeof doc.acceptedCount === 'number' ? `${doc.acceptedCount} ${doc.qcCountUnit || 'pcs'}` : '—'}
                {typeof doc.acceptedWeight === 'number' && (
                  <span className="block text-[11px] font-normal text-emerald-700">
                    {doc.acceptedWeight} {doc.qcWeightUnit || 'kg'}{doc.qcWeightIsNominal ? ' nominal' : ''}
                  </span>
                )}
              </span>
            </div>
            <div className="col-span-2">
              <span className="text-slate-500 block">Held / Retained Disposition</span>
              <span className="font-mono text-xs font-medium text-sky-900 tabular-nums">
                {typeof doc.heldCount === 'number'
                  ? `${doc.heldCount} ${doc.qcCountUnit || 'pcs'}${typeof doc.heldWeight === 'number' ? ` (${doc.heldWeight} ${doc.qcWeightUnit || 'kg'}${doc.qcWeightIsNominal ? ' nominal' : ''})` : ''}${doc.qcDispositionNote ? ` — ${doc.qcDispositionNote}` : ''}`
                  : '0 pcs'}
              </span>
            </div>
          </>
        ) : (
          <div className={highlightFieldKey === 'quantity' ? 'bg-teal-50/70 p-1.5 -m-1.5 rounded' : ''}>
            <span className="text-slate-500 block">Recorded Quantity</span>
            <span className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
              {typeof doc.quantity === 'number'
                ? `${doc.quantity} ${doc.unit || ''}${doc.category === 'delivery_challan' && typeof doc.dispatchedCount === 'number' ? ` (${doc.dispatchedCount} ${doc.dispatchedCountUnit || 'pcs'})` : ''}`
                : '—'}
            </span>
          </div>
        )}
        <div className={highlightFieldKey === 'totalValue' ? 'bg-teal-50/70 p-1.5 -m-1.5 rounded' : ''}>
          <span className="text-slate-500 block">Document Value</span>
          <span className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
            {doc.totalValue ? formatInr(doc.totalValue) : '—'}
          </span>
        </div>
      </div>

      {doc.remarks && (
        <div className="pt-3 text-xs">
          <span className="text-slate-500 block mb-0.5">Document Remarks</span>
          <p className="text-slate-700 leading-relaxed">{doc.remarks}</p>
        </div>
      )}

      <div className="mt-4 pt-3 border-t border-slate-100 flex items-center gap-2 text-[11px] text-slate-500">
        <FileText className="h-3.5 w-3.5 text-slate-400 shrink-0" />
        <span className="font-mono truncate">{doc.id}</span>
        <span aria-hidden="true">·</span>
        <span className="truncate">{doc.fileName}</span>
      </div>
    </div>
  );
}
