import type {
  DataControlType,
  ApplyDataControlsParams,
  CheckedFilterOptions,
  FilterKey,
  Filters,
  NextDataControls,
} from '@/app/_components/data-controls/types';
import { allFilterKeys, EMPTY_FILTERS } from '@/app/_components/data-controls/types';
import { usePathname } from 'next/navigation';
import type { UseDataControlsProps } from './useDataControlsTypes';
import type { InventoryItem } from '@/app/_components/inventory/types';
import { useRef, useMemo, useCallback, useEffect, useState } from 'react';
import { fetchApiDataInventory } from '../../services/apiData';
import { fetchLocalDataInventory } from '../../services/localData';
import { useSearch } from '../search/useSearch';
import { useAuth } from '../useAuth';
import { debug } from '@/lib/utils/debug';
import { usePagination } from '../pagination/usePagination';
import { getLocalStorage } from '@/lib/utils/storage';
import { INVENTORY_PAGE_SIZE_KEY, INVENTORY_VIEW_KEY } from '@/lib/utils/constants';
import { PAGE_SIZE_OPTIONS } from '../useInventory';
import { useFilters } from '../filters/useFilters';
import { DEFAULT_PAGE_SIZE } from '../pagination/paginationTypes';

const SEARCH_DEBOUNCE_MS = 800;

export function useDataControls({
  baseInventory,
  setBaseInventory,
  setIsInventoryLoading,
  setInventoryError,
  isInitialInventoryLoad,
  filteredInventoryPage,
  totalFilteredInventoryCount,
  setFilteredInventoryPage,
  setTotalFilteredInventoryCount,
  setTotalInventoryCount,
  setInventoryView,
}: UseDataControlsProps) {
  const { authorizationHeader } = useAuth();
  const abortSignalRef = useRef<AbortController>(new AbortController());
  const [changedSince, setChangedSince] = useState('');
  const pathname = usePathname();
  const initialUrlDataControls = useRef<NextDataControls | null>(null);
  const isUrlSyncEnabled = useRef(false);
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /* Search */
  const { searchProgress, setSearchProgress, searchQuery, setSearchQuery } = useSearch();

  /* Pagination */
  const { pageNumber, setPageNumber, pageSize, setPageSize, totalPages, paginatedItems } =
    usePagination({ filteredInventoryPage, totalFilteredInventoryCount });

  /* Filters */
  const {
    filters,
    setFilters,
    getCheckedFilterOptions,
    checkedFilterOptions,
    availableFilters,
    loadAvailableFilters,
  } = useFilters();

  /* Data Controls Logic */
  const dataControlToStateMap: Record<DataControlType, [any, (value: any) => void]> = useMemo(
    () => ({
      search: [searchQuery, setSearchQuery],
      filters: [filters, setFilters],
      changedSince: [changedSince, setChangedSince],
      pageNumber: [pageNumber, setPageNumber],
      pageSize: [pageSize, setPageSize],
    }),
    [
      changedSince,
      filters,
      pageNumber,
      pageSize,
      searchQuery,
      setFilters,
      setPageNumber,
      setPageSize,
      setSearchQuery,
    ],
  );

  const resetDataControls = async () => {
    await applyDataControls({
      nextDataControls: {
        search: '',
        changedSince: '',
        filters: Object.entries(filters).reduce((acc, [key, value]) => {
          if ('message' in value) {
            acc[key as FilterKey] = value;
          } else {
            acc[key as FilterKey] = value.map((opt) => ({
              ...opt,
              checked: false,
            }));
          }
          return acc;
        }, {} as Filters),
        pageNumber: 1,
        pageSize,
      },
    });
  };

  const applyDataControls = useCallback(
    async ({ nextDataControls }: ApplyDataControlsParams) => {
      // On page number change only in client mode, update the page number and return early to avoid unnecessary processing
      if (
        !process.env.TMC_SERVER_URL &&
        !isInitialInventoryLoad.current &&
        nextDataControls.pageNumber !== undefined &&
        Object.keys(nextDataControls).length === 1
      ) {
        setPageNumber(nextDataControls.pageNumber);
        return;
      }

      // This run already includes the latest search query
      if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);

      // If page number is not specified, calculate it based on the page size and first visible item index
      if (nextDataControls.pageNumber === undefined) {
        const nextPageSize = nextDataControls.pageSize;
        const isPageSizeOnlyChange =
          nextPageSize !== undefined &&
          nextDataControls.search === undefined &&
          nextDataControls.filters === undefined &&
          nextDataControls.changedSince === undefined;
        // On a page size change, go to the page holding the first currently visible item
        const firstVisibleItemIndex = (pageNumber - 1) * pageSize;
        nextDataControls = {
          ...nextDataControls,
          pageNumber: isPageSizeOnlyChange
            ? Math.floor(firstVisibleItemIndex / nextPageSize) + 1
            : 1,
        };
      }

      debug('Setting inventory to loading');
      setIsInventoryLoading(true);
      setInventoryError(null);

      debug('Applying data controls with next options:', nextDataControls);
      debug('Updating state for data controls');
      // Update the state for each data control based on the next values
      (Object.keys(nextDataControls) as DataControlType[]).forEach((key) => {
        const [, setState] = dataControlToStateMap[key];
        setState(nextDataControls[key]);
      });
      const nextDataControlValues: Record<DataControlType, any> = {
        search: (nextDataControls.search ?? searchQuery).trim(),
        filters: nextDataControls.filters
          ? getCheckedFilterOptions(nextDataControls.filters)
          : checkedFilterOptions,
        changedSince: nextDataControls.changedSince ?? changedSince,
        pageNumber: nextDataControls.pageNumber ?? pageNumber,
        pageSize: nextDataControls.pageSize ?? pageSize,
      };

      // Update the controller
      abortSignalRef.current.abort();
      const controller = new AbortController();
      abortSignalRef.current = controller;

      // Start search progress if there is a search query
      searchQuery.trim() && setSearchProgress(80);

      try {
        let nextFilteredInventory: InventoryItem[];
        let nextFilteredInventoryCount: number;
        //Server Filtering
        if (process.env.TMC_SERVER_URL) {
          debug('Applying server filters');
          const hasSearchDataControl = nextDataControlValues.search.length > 0;
          const apiFilters = {
            ...nextDataControlValues.filters,
            ...(nextDataControlValues.changedSince
              ? { changedSince: nextDataControlValues.changedSince.replace(/-/g, '') }
              : {}),
          };
          const hasFilterControls = Object.keys(apiFilters).length > 0;
          const isSearchNFilter = hasSearchDataControl && hasFilterControls;

          // If this is the initial load, fetch the unfiltered inventory to get the total count first
          if (isInitialInventoryLoad.current) {
            debug('Initial load with data controls, fetching unfiltered inventory first');
            const baseInventory = await fetchApiDataInventory(
              process.env.API_BASE,
              {
                signal: controller.signal,
                authorizationHeader,
              },
              nextDataControlValues.pageNumber,
              nextDataControlValues.pageSize,
            );
            if (controller.signal.aborted) return;
            debug('Setting total inventory count: ', baseInventory.meta.page.totalElements);
            setTotalInventoryCount(baseInventory.meta.page.totalElements);
            isInitialInventoryLoad.current = false;
            if (!(hasSearchDataControl || hasFilterControls)) {
              setFilteredInventoryPage(baseInventory.data as InventoryItem[]);
              setTotalFilteredInventoryCount(baseInventory.meta.page.totalElements);
              if (!baseInventory.data.length) setInventoryError('The inventory is empty');
              return;
            }
          }

          const [filterResponse, searchResponse] = await Promise.all([
            isInitialInventoryLoad.current || !isSearchNFilter || hasFilterControls
              ? fetchApiDataInventory(
                  process.env.API_BASE,
                  {
                    signal: controller.signal,
                    authorizationHeader,
                    filters: apiFilters,
                  },
                  isSearchNFilter ? undefined : nextDataControlValues.pageNumber,
                  isSearchNFilter ? undefined : nextDataControlValues.pageSize,
                )
              : undefined,
            hasSearchDataControl
              ? fetchApiDataInventory(
                  process.env.API_BASE,
                  {
                    signal: controller.signal,
                    authorizationHeader,
                    search: nextDataControlValues.search,
                  },
                  isSearchNFilter ? undefined : nextDataControlValues.pageNumber,
                  isSearchNFilter ? undefined : nextDataControlValues.pageSize,
                )
              : undefined,
          ]);
          debug('Filter response:', filterResponse);
          debug('Search response:', searchResponse);

          if (filterResponse && searchResponse) {
            debug('Both filter and search applied');
            const searchTmNames = new Set(
              (searchResponse.data as InventoryItem[]).map((item) => item.tmName),
            );
            nextFilteredInventory = (filterResponse.data as InventoryItem[]).filter((item) =>
              searchTmNames.has(item.tmName),
            );
            nextFilteredInventoryCount = nextFilteredInventory.length;
            const pageStart =
              (nextDataControlValues.pageNumber - 1) * nextDataControlValues.pageSize;
            nextFilteredInventory = nextFilteredInventory.slice(
              pageStart,
              pageStart + nextDataControlValues.pageSize,
            );
          } else {
            const response = filterResponse ?? searchResponse;
            nextFilteredInventory = (response?.data as InventoryItem[] | undefined) ?? [];
            nextFilteredInventoryCount = response?.meta.page.totalElements ?? 0;
          }
        } else {
          // Client Filtering
          debug('Applying client filters');
          let inventory = baseInventory;
          if (isInitialInventoryLoad.current) {
            const response = await fetchLocalDataInventory(controller.signal);
            if (controller.signal.aborted) return;
            inventory = response;
            setBaseInventory(inventory);
            setTotalInventoryCount(inventory.length);
            isInitialInventoryLoad.current = false;
          }
          const selectedFilters: CheckedFilterOptions = nextDataControlValues.filters;
          const query = nextDataControlValues.search.toLowerCase();
          const changedSinceDate = nextDataControlValues.changedSince.replace(/-/g, '');
          nextFilteredInventory = inventory.filter((item) => {
            const matchesChangedSince =
              !changedSinceDate ||
              item.versions?.some(
                (version) =>
                  /^\d{14}$/.test(version.timestamp) &&
                  version.timestamp.slice(0, 8) >= changedSinceDate,
              );
            const matchesCatalog =
              !selectedFilters.repository?.length ||
              selectedFilters.repository?.includes(item.repo);
            const matchesManufacturer =
              !selectedFilters.manufacturer?.length ||
              selectedFilters.manufacturer.some(
                (manufacturer) =>
                  manufacturer.toLowerCase() ===
                  item['schema:manufacturer']?.['schema:name']?.toLowerCase(),
              );
            const matchesAuthor =
              !selectedFilters.author?.length ||
              selectedFilters.author.some(
                (author) =>
                  author.toLowerCase() === item['schema:author']?.['schema:name']?.toLowerCase(),
              );
            const matchesProtocol =
              !selectedFilters.protocol?.length ||
              selectedFilters.protocol.some((protocol) =>
                item.protocols?.some(
                  (itemProtocol) => itemProtocol.toLowerCase() === protocol.toLowerCase(),
                ),
              );
            const matchesSearch =
              !query ||
              [
                item.name,
                item.tmName,
                item['schema:mpn'],
                item['schema:description'],
                item['schema:author']?.['schema:name'],
                item['schema:manufacturer']?.['schema:name'],
                ...(item.versions?.map((version) => version.description) ?? []),
              ].some((value) => value?.toLowerCase().includes(query));
            return (
              matchesChangedSince &&
              matchesCatalog &&
              matchesManufacturer &&
              matchesAuthor &&
              matchesProtocol &&
              matchesSearch
            );
          });
          nextFilteredInventoryCount = nextFilteredInventory.length;
        }
        if (controller.signal.aborted) return;
        debug('Setting total filtered inventory count:', nextFilteredInventoryCount);
        setTotalFilteredInventoryCount(nextFilteredInventoryCount);
        setFilteredInventoryPage(nextFilteredInventory);
        if (!nextFilteredInventory.length) {
          setInventoryError(
            isInitialInventoryLoad.current
              ? 'The inventory is empty'
              : 'No items match these filters',
          );
        }
        return nextFilteredInventory;
      } catch (err: unknown) {
        console.error(err instanceof Response ? await err.text() : err);
        if (controller.signal.aborted) {
          return;
        }
        setInventoryError("That didn't work. Please try again.");
      } finally {
        if (!controller.signal.aborted) {
          searchQuery.trim() && setSearchProgress(100);
          setIsInventoryLoading(false);
        }
      }
    },
    [
      authorizationHeader,
      baseInventory,
      changedSince,
      checkedFilterOptions,
      dataControlToStateMap,
      getCheckedFilterOptions,
      isInitialInventoryLoad,
      pageNumber,
      pageSize,
      searchQuery,
      setBaseInventory,
      setFilteredInventoryPage,
      setInventoryError,
      setIsInventoryLoading,
      setPageNumber,
      setSearchProgress,
      setTotalFilteredInventoryCount,
      setTotalInventoryCount,
    ],
  );

  const applyDataControlsRef = useRef(applyDataControls);
  useEffect(() => {
    applyDataControlsRef.current = applyDataControls;
  }, [applyDataControls]);

  const debouncedSearch = useCallback(
    (query: string) => {
      setSearchQuery(query);
      if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
      if (!query) {
        void applyDataControlsRef.current({ nextDataControls: { search: query } });
      } else {
        searchDebounceRef.current = setTimeout(() => {
          void applyDataControlsRef.current({ nextDataControls: { search: query } });
        }, SEARCH_DEBOUNCE_MS);
      }
    },
    [setSearchQuery],
  );

  /* Keep the URL in sync with the data controls (must run before the initial load effect) */
  useEffect(() => {
    if (!isUrlSyncEnabled.current || pathname !== '/') return;
    const params = new URLSearchParams();
    const search = searchQuery.trim();
    if (search) params.set('search', search);
    for (const [key, values] of Object.entries(checkedFilterOptions)) {
      values.forEach((value) => params.append(key, value));
    }
    if (changedSince) params.set('changedSince', changedSince);
    if (pageNumber > 1) params.set('page', String(pageNumber));
    const query = params.toString();
    const nextUrlSearch = query ? `?${query}` : '';
    if (nextUrlSearch !== window.location.search) {
      window.history.replaceState(null, '', nextUrlSearch || window.location.pathname);
    }
  }, [pathname, searchQuery, checkedFilterOptions, changedSince, pageNumber]);

  useEffect(() => {
    debug('Starting initial load');

    /* Data controls from the URL */
    if (pathname === '/') {
      initialUrlDataControls.current ??= parseUrlDataControls(window.location.search);
    }
    isUrlSyncEnabled.current = true;

    /* View Preference */
    try {
      const storedView = getLocalStorage(INVENTORY_VIEW_KEY);
      if (storedView === 'grid' || storedView === 'list') {
        debug(`Setting view preference to "${storedView}"`);
        setInventoryView(storedView);
      }
    } catch (error) {
      console.warn('Could not restore the results view preference', error);
    }

    /* Page Size Preference */
    let pageSize = DEFAULT_PAGE_SIZE;
    try {
      const storedPageSize = Number(getLocalStorage(INVENTORY_PAGE_SIZE_KEY));
      if (PAGE_SIZE_OPTIONS.includes(storedPageSize)) {
        setPageSize(storedPageSize); // triggers application of filters
        pageSize = storedPageSize;
        debug('Setting page size preference to', storedPageSize);
      }
    } catch (error) {
      setPageSize(DEFAULT_PAGE_SIZE); // triggers application of filters
      console.warn('Could not restore the page size preference', error);
    }

    /* Load inventory */
    void applyDataControls({
      nextDataControls: { pageSize, ...initialUrlDataControls.current },
    });

    /* Load available filters */
    const filterController = new AbortController();
    void loadAvailableFilters(filterController.signal).catch((err: unknown) => {
      if (!filterController.signal.aborted) console.error(err);
    });

    return () => {
      if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
      abortSignalRef.current.abort();
      filterController.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggleFilter = useCallback(
    async (filterType: FilterKey, optionValue: string) => {
      if ('message' in filters[filterType]) return;
      const singleSelect = filterType === 'repository';
      await applyDataControls({
        nextDataControls: {
          filters: {
            ...filters,
            [filterType]: filters[filterType].map((opt) =>
              opt.value === optionValue
                ? { ...opt, checked: !opt.checked }
                : singleSelect
                  ? { ...opt, checked: false }
                  : opt,
            ),
          },
        },
      });
    },
    [applyDataControls, filters],
  );

  return {
    filters,
    changedSince,
    setFilters,
    toggleFilter,
    resetDataControls,
    applyDataControls,
    availableFilters,
    checkedFilterOptions,

    /* Search */
    searchQuery,
    setSearchQuery,
    debouncedSearch,
    searchProgress,

    /* Pagination */
    pageNumber,
    setPageNumber,
    pageSize,
    setPageSize,
    totalPages,
    paginatedItems,
  };
}

function parseUrlDataControls(urlSearch: string): NextDataControls {
  const params = new URLSearchParams(urlSearch);
  const controls: NextDataControls = {};

  const search = params.get('search');
  if (search) controls.search = search;

  const changedSince = params.get('changedSince');
  if (changedSince && /^\d{4}-\d{2}-\d{2}$/.test(changedSince)) {
    controls.changedSince = changedSince;
  }

  const page = Number(params.get('page'));
  if (Number.isInteger(page) && page > 1) controls.pageNumber = page;

  const filters: Filters = { ...EMPTY_FILTERS };
  let hasFilters = false;
  for (const key of allFilterKeys) {
    if (key === 'changedSince') continue;
    const values = params.getAll(key).filter(Boolean);
    if (!values.length) continue;
    filters[key] = values.map((value) => ({ value, checked: true }));
    hasFilters = true;
  }
  if (hasFilters) controls.filters = filters;

  return controls;
}
