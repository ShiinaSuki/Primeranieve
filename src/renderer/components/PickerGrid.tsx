import { type ReactNode, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Virtualizer } from 'virtua';

interface Props<T> {
  items: readonly T[];
  columns: number;
  rowSize: number;
  gridClass: string;
  scrollRoot: HTMLDivElement | null;
  children: (item: T, index: number) => ReactNode;
}

/** Render a small buffer of rows around the viewport, keeping arrow navigation across row boundaries. */
export default function PickerGrid<T>({ items, columns, rowSize, gridClass, scrollRoot, children }: Props<T>) {
  const container = useRef<HTMLDivElement>(null);
  const scrollRef = useMemo(() => ({ current: scrollRoot }), [scrollRoot]);
  const [startMargin, setStartMargin] = useState(0);
  const rowCount = Math.ceil(items.length / columns);
  const rows = useMemo(() => Array.from({ length: rowCount }, (_, index) => index * columns), [rowCount, columns]);
  // Recent items and section headings share the same scroll area.
  useLayoutEffect(() => {
    const node = container.current;
    if (!scrollRoot || !node) return;
    setStartMargin(node.offsetTop);
  });
  if (rowCount <= 3)
    return (
      <div data-face-grid className={gridClass}>
        {items.map(children)}
      </div>
    );
  return (
    <div ref={container} data-face-grid>
      {scrollRoot && (
        <Virtualizer
          data={rows}
          scrollRef={scrollRef}
          startMargin={startMargin}
          itemSize={rowSize}
          bufferSize={rowSize * 1.5}
        >
          {(start) => (
            <div key={start} className={columns === 8 ? 'pb-0.5' : 'pb-1'}>
              <div className={gridClass}>
                {items.slice(start, start + columns).map((item, i) => children(item, start + i))}
              </div>
            </div>
          )}
        </Virtualizer>
      )}
    </div>
  );
}
