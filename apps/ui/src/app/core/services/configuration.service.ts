import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { Observable, of, map, tap, catchError, timeout } from 'rxjs';
import {
  CountryOption,
  PublicHoliday,
  SubdivisionOption,
  OpenHolidayResponse,
  OpenSubdivisionResponse,
} from '../../pages/components/configuration/configuration.model';

const WIKIPEDIA_API_URL =
  'https://en.wikipedia.org/w/api.php?action=parse&page=List_of_minimum_annual_leave_by_country&prop=text&format=json&origin=*';

@Injectable({ providedIn: 'root' })
export class ConfigurationService {
  private readonly http = inject(HttpClient);
  private leaveCache: Map<string, number> | null = null;
  private countriesCache: CountryOption[] | null = null;
  private subdivisionsCache = new Map<string, SubdivisionOption[]>();

  getConfiguration<T extends { country_name: string; country_code: string }>() {
    return this.http.get<T>('https://ipapi.co/json/').pipe(timeout(4000));
  }

  getAvailableCountries(): Observable<CountryOption[]> {
    if (this.countriesCache) {
      return of(this.countriesCache);
    }
    return this.http
      .get<CountryOption[]>('https://date.nager.at/api/v3/AvailableCountries')
      .pipe(
        map((countries) => countries.sort((a, b) => a.name.localeCompare(b.name))),
        tap((countries) => (this.countriesCache = countries)),
      );
  }

  /**
   * Nationwide public holidays only. Nager also returns regional entries
   * (`global: false`) and non-public types (bank, school, observance…) which
   * are not a day off for everyone, so they must not be treated as free days.
   */
  getPublicHolidays(year: number, countryCode: string): Observable<PublicHoliday[]> {
    return this.http
      .get<PublicHoliday[] | null>(
        `https://date.nager.at/api/v3/PublicHolidays/${year}/${countryCode}`,
      )
      .pipe(
        map((holidays) =>
          (holidays ?? []).filter(
            (h) => h.global && (!h.types?.length || h.types.includes('Public')),
          ),
        ),
      );
  }

  getSubdivisions(countryCode: string): Observable<SubdivisionOption[]> {
    const cached = this.subdivisionsCache.get(countryCode);
    if (cached) return of(cached);

    return this.http
      .get<OpenSubdivisionResponse[]>(
        `https://openholidaysapi.org/Subdivisions?countryIsoCode=${countryCode}`,
      )
      .pipe(
        map((items) =>
          items.map((item) => ({
            code: item.code,
            name: this.extractEnglishName(item.name) || item.shortName,
          })),
        ),
        tap((subdivisions) => this.subdivisionsCache.set(countryCode, subdivisions)),
        catchError(() => of([])),
      );
  }

  getOpenHolidays(
    year: number,
    countryCode: string,
    subdivisionCode?: string,
  ): Observable<PublicHoliday[]> {
    let url =
      `https://openholidaysapi.org/PublicHolidays` +
      `?countryIsoCode=${countryCode}&languageIsoCode=EN` +
      `&validFrom=${year}-01-01&validTo=${year}-12-31`;

    if (subdivisionCode) {
      url += `&subdivisionCode=${subdivisionCode}`;
    }

    return this.http.get<OpenHolidayResponse[] | null>(url).pipe(
      map((items) =>
        (items ?? [])
          // Keep nationwide holidays and the ones that apply to the whole selected
          // region. The API also returns city-level ones (e.g. Augsburg for DE-BY).
          .filter(
            (item) =>
              item.nationwide ||
              (!!subdivisionCode &&
                (item.subdivisions ?? []).some((s) => s.code === subdivisionCode)),
          )
          .flatMap((item) =>
            // A holiday can span several days: one entry per day
            this.expandDateRange(item.startDate, item.endDate).map((date) => ({
              date,
              localName: this.extractEnglishName(item.name) || '',
              name: this.extractEnglishName(item.name) || '',
              countryCode,
              fixed: false,
              global: item.nationwide,
              counties: item.subdivisions?.map((s) => s.code) ?? null,
              launchYear: null,
              types: [item.type],
            })),
          ),
      ),
    );
  }

  private expandDateRange(startDate: string, endDate: string): string[] {
    if (!endDate || endDate <= startDate) return [startDate];

    const dates: string[] = [];
    const d = new Date(startDate + 'T00:00:00');
    const end = new Date(endDate + 'T00:00:00');
    // Guard against bad data producing a huge range
    for (let i = 0; d <= end && i < 31; i++) {
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      dates.push(`${d.getFullYear()}-${m}-${day}`);
      d.setDate(d.getDate() + 1);
    }
    return dates;
  }

  private extractEnglishName(names: { language: string; text: string }[]): string {
    return names.find((n) => n.language === 'EN')?.text ?? names[0]?.text ?? '';
  }

  getMinimumLeave(countryName: string): Observable<{ minimumLeaveDays: number | null }> {
    if (this.leaveCache) {
      return of({ minimumLeaveDays: this.lookupCountry(countryName) });
    }

    return this.http.get<{ parse: { text: Record<string, string> } }>(WIKIPEDIA_API_URL).pipe(
      map((response) => {
        const html = response.parse.text['*'];
        this.leaveCache = this.parseLeaveTable(html);
        return { minimumLeaveDays: this.lookupCountry(countryName) };
      }),
      catchError(() => of({ minimumLeaveDays: null })),
    );
  }

  private lookupCountry(countryName: string): number | null {
    const normalized = this.normalizeCountryName(countryName);
    return this.leaveCache?.get(normalized) ?? null;
  }

  private parseLeaveTable(html: string): Map<string, number> {
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    const data = new Map<string, number>();

    doc.querySelectorAll('table.wikitable tbody tr').forEach((row) => {
      const cells = row.querySelectorAll('td');
      if (cells.length < 2) return;

      const rawCountry = (cells[0].textContent ?? '').trim();
      const rawDays = (cells[1].textContent ?? '').trim();

      const country = this.normalizeCountryName(rawCountry);
      if (!country) return;

      const match = rawDays.match(/^(\d+)/);
      if (match) {
        data.set(country, parseInt(match[1], 10));
      }
    });

    return data;
  }

  private normalizeCountryName(name: string): string {
    return name
      .replace(/\[.*?\]/g, '')
      .replace(/\(.*?\)/g, '')
      .replace(/^the\s+/i, '')
      .trim()
      .toLowerCase();
  }
}
