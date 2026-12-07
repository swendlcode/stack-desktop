import { useState } from 'react';
import { useFilterStore } from '../../stores/filterStore';
import { formatCount } from '../../utils/formatters';
import { Shuffle } from '../ui/icons';
import { SortDropdown } from './SortDropdown';

interface ResultsHeaderProps {
  resultCount: number;
}

export function ResultsHeader({ resultCount }: ResultsHeaderProps) {
  const setSort = useFilterStore((s) => s.setSort);
  const [shuffleFlip, setShuffleFlip] = useState(false);

  const handleShuffle = () => {
    setSort({ field: 'random', direction: shuffleFlip ? 'asc' : 'desc' });
    setShuffleFlip((v) => !v);
  };

  return (
    <div className="flex items-center justify-between gap-2 border-b border-gray-700/50 bg-gray-900/50 px-3 py-2 sm:px-6 sm:py-3">
      {/* Left: Result count */}
      <span className="mono text-sm text-gray-500 whitespace-nowrap">
        {formatCount(resultCount)}{' '}
        {resultCount === 1 ? 'result' : 'results'}
      </span>

      {/* Right: Sort dropdown */}
      <div className="flex items-center gap-2">
        <button
          onClick={handleShuffle}
          className="flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-gray-600 bg-transparent text-gray-300 transition-colors hover:border-gray-500 hover:bg-gray-800 hover:text-stack-white md:h-8 md:w-8"
          aria-label="Shuffle results"
          title="Shuffle results"
        >
          <Shuffle size={14} color="currentColor" variant="Linear" />
        </button>
        <SortDropdown />
      </div>
    </div>
  );
}