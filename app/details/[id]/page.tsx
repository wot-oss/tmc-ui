'use client';
import Dropdown from '@/app/_components/base/Dropdown';
import Loader from '@/app/_components/base/Loader';
import { fetchTmContentFromServer } from '@/lib/services/apiData';
import { fetchLocalThingModel } from '@/lib/services/localData';
import { TDViewer, type TDViewerProps } from '@editdor/viewer';
import '@editdor/viewer/style.css';
import {
  ArrowLeftIcon,
  ArrowsPointingOutIcon,
  ShareIcon,
  CodeBracketIcon,
} from '@heroicons/react/20/solid';
import { useAuth } from '@/lib/hooks/useAuth';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { ErrorUI } from '@/app/_components/error/ErrorUI';
import type { DetailedInventoryItem } from '@/app/_components/inventory/types';
import { buildItemImageSrc } from '@/app/_components/inventory/InventoryResults';
import Button from '@/app/_components/base/Button';
import { TmJsonModal } from './_components/TmJsonModal';
import ShareModal from './_components/ShareModal';
import { buildDetailsId, buildDetailsPath, decodeDetailsId } from '@/lib/utils/details';
import styles from './tdViewer.module.css';

// TODO: create a loading component that shows the loader only after 1-2 seconds to avoid UI flash
export default function Details() {
  const { id: paramId } = useParams<{ id: string }>();
  const id = decodeDetailsId(paramId);

  const { authorizationHeader } = useAuth();
  const router = useRouter();

  // TM data
  const [TM, setTM] = useState<DetailedInventoryItem | null>(null);

  // Page state
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setLoading] = useState(true);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [isTmJsonOpen, setTmJsonOpen] = useState(false);

  const imageSrc = buildItemImageSrc(TM?.tmName || TM?.name, TM?.attachments, TM?.repo);
  const imageTitle = TM?.title || TM?.name || TM?.tmName || 'Product image';

  const navigateBack = () => {
    router.push('/', { scroll: false });
  };

  // Load Thing Model
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      setError(null);
      setLoading(true);
      try {
        let data: DetailedInventoryItem | null = null;

        if (process.env.TMC_SERVER_URL) {
          data = await fetchTmContentFromServer(id, {
            authorizationHeader,
            signal: controller.signal,
          });
        } else {
          data = await fetchLocalThingModel(id, controller.signal);
        }
        if (!controller.signal.aborted) setTM(data);
      } catch (err) {
        if (controller.signal.aborted) return;
        console.error(err);
        setError(err instanceof Error ? err.message : 'Failed to load item.');
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [id, authorizationHeader]);

  const dropdownData: { key: string; value: string }[] =
    TM?.versions?.map((version) => {
      return {
        key: buildDetailsId(version.tmID, version.repo || TM.repo),
        value: version.version.model,
      };
    }) ?? [];

  if (error)
    return (
      <div className="mx-auto w-full max-w-3xl p-6 sm:px-6 sm:pt-16 lg:px-8">
        <ErrorUI description={error} buttonOnclick={navigateBack} />
      </div>
    );

  if (!TM || isLoading)
    return (
      <div className="bg-surface-canvas flex min-h-dvh items-center justify-center">
        <Loader text="Loading Thing Model..." />
      </div>
    );

  const lastChangedTimestamp =
    TM.versions?.find(
      (version) =>
        buildDetailsId(version.tmID, version.repo || TM.repo) === id || version.tmID === id,
    )?.timestamp || TM.modified;
  const timestampText = String(lastChangedTimestamp ?? '').trim();
  const compactTimestamp = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(timestampText);
  let lastChangedDate: Date | null = null;

  if (compactTimestamp) {
    const [, year, month, day, hour, minute, second] = compactTimestamp;
    lastChangedDate = new Date(
      Date.UTC(
        Number(year),
        Number(month) - 1,
        Number(day),
        Number(hour),
        Number(minute),
        Number(second),
      ),
    );
  } else if (/^[+-]?\d+(?:\.\d+)?$/.test(timestampText)) {
    const unixTimestamp = Number(timestampText);
    lastChangedDate = new Date(
      Math.abs(unixTimestamp) < 1e12 ? unixTimestamp * 1000 : unixTimestamp,
    );
  } else if (timestampText) {
    lastChangedDate = new Date(timestampText);
  }

  const lastChangedLabel =
    lastChangedDate && !Number.isNaN(lastChangedDate.getTime())
      ? lastChangedDate.toLocaleDateString(undefined, {
          year: 'numeric',
          month: 'long',
          day: 'numeric',
        })
      : 'Not provided';

  const compareVersions = (a: string, b: string): number => {
    const av = a.split('.').map(Number);
    const bv = b.split('.').map(Number);
    for (let i = 0; i < Math.max(av.length, bv.length); i++) {
      const diff = (av[i] ?? 0) - (bv[i] ?? 0);
      if (diff !== 0) return diff;
    }
    return 0;
  };

  const latestVersion =
    TM.versions?.reduce<string | undefined>((latest, current) => {
      const model = current.version?.model;
      if (!model) return latest;
      return !latest || compareVersions(model, latest) > 0 ? model : latest;
    }, undefined) ?? TM.version?.model;

  return (
    <div className="bg-surface-canvas min-h-dvh">
      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 sm:py-10 lg:px-8">
        <header className="border-border-subtle mb-8 border-b pb-6">
          <Button
            type="button"
            onClick={navigateBack}
            className="text-interactive-primary hover:text-interactive-hover mb-2 px-0"
            variant="plain"
            size="sm"
          >
            <ArrowLeftIcon aria-hidden="true" className="size-4" />
            Back to catalog
          </Button>
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
            <h1 className="text-text-primary min-w-0 flex-1 text-3xl font-semibold wrap-break-word sm:text-4xl">
              {TM.title || TM.name || TM.tmName || 'Untitled Thing Model'}
            </h1>
            <div className="flex shrink-0 flex-wrap gap-2">
              <Button
                type="button"
                onClick={() => {
                  setTmJsonOpen(true);
                }}
                className="justify-center gap-1.5 border"
                variant="outlined"
                size="sm"
              >
                <CodeBracketIcon aria-hidden="true" className="size-4 shrink-0" />
                Open TM JSON
              </Button>
              <Button
                type="button"
                onClick={() => setShareUrl(window.location.href)}
                className="justify-center gap-1.5 border"
                variant="outlined"
                size="sm"
              >
                <ShareIcon aria-hidden="true" className="size-4 shrink-0" />
                Share
              </Button>
            </div>
          </div>
          {(TM.description || TM['schema:description']) && (
            <p className="text-text-secondary mt-3 max-w-2xl text-sm leading-6 wrap-break-word">
              {TM.description || TM['schema:description']}
            </p>
          )}
        </header>
        <div className="grid min-w-0 gap-8 md:grid-cols-[18rem_minmax(0,1fr)] lg:gap-12">
          <aside className="min-w-0">
            <Link
              href={buildDetailsPath(id, true)}
              aria-label={`Open image of ${imageTitle} in fullscreen`}
              title="View fullscreen"
              className="bg-media focus-visible:outline-focus-ring relative block w-full cursor-pointer overflow-hidden rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2"
            >
              <img
                alt={`Product image of ${imageTitle}`}
                src={imageSrc}
                className="aspect-square w-full object-contain p-6"
              />
              <span className="bg-surface-modal text-text-primary absolute right-3 bottom-3 rounded p-1.5 shadow-sm">
                <ArrowsPointingOutIcon aria-hidden="true" className="size-4" />
              </span>
            </Link>
            {(TM.versions?.length ?? 0) > 1 && (
              <div className="mt-5">
                <div className="mb-2 flex items-baseline justify-between gap-2">
                  <label
                    htmlFor="currentVersion"
                    className="text-text-secondary text-sm font-medium"
                  >
                    Current version
                  </label>
                  <span className="text-text-tertiary text-right text-xs">
                    {TM.versions?.length ?? 0} versions available
                  </span>
                </div>
                <Dropdown
                  label="Current version"
                  id="currentVersion"
                  options={dropdownData}
                  value={id}
                  onChange={(value) => {
                    router.replace(buildDetailsPath(value ?? ''));
                  }}
                  showChevron={true}
                  wrapperClassName="w-full"
                  className="block h-10 w-full px-3"
                ></Dropdown>
              </div>
            )}
          </aside>
          <div className="min-w-0">
            <section aria-labelledby="overview-heading">
              <h2 id="overview-heading" className="text-text-primary text-lg font-semibold">
                Overview
              </h2>
              <dl className="mt-5 grid gap-x-8 gap-y-6 sm:grid-cols-2">
                {[
                  { label: 'Manufacturer', value: TM['schema:manufacturer']?.['schema:name'] },
                  { label: 'Author', value: TM['schema:author']?.['schema:name'] },
                  { label: 'Manufacturer Part Number', value: TM['schema:mpn'] },
                  { label: 'Latest version', value: latestVersion },
                  { label: 'Last changed', value: lastChangedLabel },
                ].map(({ label, value }) => (
                  <div key={label} className="min-w-0">
                    <dt className="text-text-secondary text-xs font-medium">{label}</dt>
                    <dd className="text-text-primary mt-1 text-base font-medium wrap-break-word">
                      {typeof value === 'string' && value ? value : 'Not provided'}
                    </dd>
                  </div>
                ))}
                <div className="min-w-0 sm:col-span-2">
                  <dt className="text-text-secondary text-xs font-medium">Model ID</dt>
                  <dd className="text-text-primary mt-2 font-mono text-sm break-all">
                    {TM.id || 'Not provided'}
                  </dd>
                </div>
              </dl>
            </section>
          </div>
        </div>
        <section aria-label="Thing Model definition" className="mt-9 min-w-0">
          <TDViewer
            key={id}
            td={TM.modelDocument as TDViewerProps['td']}
            className={styles.viewer}
          />
        </section>
      </main>
      <TmJsonModal isOpen={isTmJsonOpen} setIsOpen={setTmJsonOpen} TM={TM.modelDocument} />
      {shareUrl !== null && (
        <ShareModal url={shareUrl} version={TM.version?.model} onClose={() => setShareUrl(null)} />
      )}
    </div>
  );
}
