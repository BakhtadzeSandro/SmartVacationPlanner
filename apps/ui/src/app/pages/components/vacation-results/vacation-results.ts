import { Component, computed, effect, input, output, signal } from '@angular/core';
import { TranslateModule } from '@ngx-translate/core';
import { TooltipModule } from 'primeng/tooltip';
import { areOptionsCompatible, VacationOption } from '../../../core/utils/vacation-optimizer';

const PAGE_SIZE = 30;

@Component({
  selector: 'app-vacation-results',
  templateUrl: './vacation-results.html',
  styleUrl: './vacation-results.scss',
  imports: [TranslateModule, TooltipModule],
})
export class VacationResults {
  readonly results = input<VacationOption[]>([]);
  readonly selectedOptions = input<VacationOption[]>([]);
  readonly ptoBudget = input<number>(0);
  readonly totalPtoUsed = input<number>(0);
  readonly hasSearched = input(false);
  readonly midWeekFilteredCount = input(0);
  readonly allHolidaysOnWeekends = input(false);
  readonly minGapDays = input(0);

  readonly optionToggle = output<VacationOption>();
  readonly autoOptimize = output<void>();
  readonly clearSelection = output<void>();
  readonly exportCalendar = output<void>();

  readonly sortMode = signal<'rest' | 'efficiency'>('rest');

  readonly sortedResults = computed(() => {
    const items = [...this.results()];
    if (this.sortMode() === 'rest') {
      items.sort((a, b) => b.totalRestDays - a.totalRestDays || b.efficiency - a.efficiency);
    } else {
      items.sort((a, b) => b.efficiency - a.efficiency || b.totalRestDays - a.totalRestDays);
    }
    return items;
  });

  // Large budgets can produce hundreds of options: render them in pages.
  // Selected options are always shown, even beyond the current page.
  readonly visibleCount = signal(PAGE_SIZE);

  readonly visibleResults = computed(() => {
    const limit = this.visibleCount();
    const selected = this.selectedOptions();
    return this.sortedResults().filter(
      (option, index) =>
        index < limit ||
        selected.some((o) => o.startDate === option.startDate && o.endDate === option.endDate),
    );
  });

  readonly hiddenCount = computed(
    () => this.sortedResults().length - this.visibleResults().length,
  );

  constructor() {
    // A new result set starts from the first page again
    effect(() => {
      this.results();
      this.visibleCount.set(PAGE_SIZE);
    });
  }

  showMore(): void {
    this.visibleCount.update((count) => count + PAGE_SIZE);
  }

  readonly budgetPercent = computed(() => {
    const budget = this.ptoBudget();
    if (budget <= 0) return 0;
    return Math.min(100, Math.round((this.totalPtoUsed() / budget) * 100));
  });

  setSortMode(mode: 'rest' | 'efficiency'): void {
    this.sortMode.set(mode);
  }

  onCardClick(option: VacationOption): void {
    if (this.isDisabled(option)) return;
    this.optionToggle.emit(option);
  }

  onCardKeydown(event: KeyboardEvent, option: VacationOption): void {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      this.onCardClick(option);
    }
  }

  formatDateRange(startDate: string, endDate: string): string {
    const start = new Date(startDate + 'T00:00:00');
    const end = new Date(endDate + 'T00:00:00');
    const startStr = start.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    const endStr = end.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    return `${startStr} - ${endStr}`;
  }

  isSelected(option: VacationOption): boolean {
    return this.selectedOptions().some(
      o => o.startDate === option.startDate && o.endDate === option.endDate,
    );
  }

  isDisabled(option: VacationOption): boolean {
    if (this.isSelected(option)) return false;

    // Same rule the parent applies on toggle (overlap + minimum gap), so a card
    // never looks clickable when the click would be rejected.
    const minGapDays = this.minGapDays();
    const incompatible = this.selectedOptions().some(
      (o) => !areOptionsCompatible(o, option, minGapDays),
    );
    if (incompatible) return true;

    return this.totalPtoUsed() + option.ptoDaysUsed > this.ptoBudget();
  }
}
