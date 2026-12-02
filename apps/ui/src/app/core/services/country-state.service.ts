import { Injectable, inject, signal } from '@angular/core';
import { EMPTY, Observable, Subscription, catchError, forkJoin, finalize, map, of } from 'rxjs';
import { ConfigurationService } from './configuration.service';
import {
  CountryOption,
  SubdivisionOption,
} from '../../pages/components/configuration/configuration.model';

const COUNTRIES_WITH_REGIONAL_HOLIDAYS = new Set([
  'DE', // Germany
  'ES', // Spain
  'CH', // Switzerland
]);

const COUNTRY_KEY = 'country';
const SUBDIVISION_KEY = 'subdivision';

@Injectable({ providedIn: 'root' })
export class CountryStateService {
  private readonly configurationService = inject(ConfigurationService);

  readonly availableCountries = signal<CountryOption[]>([]);
  readonly countryCode = signal('');
  readonly countryName = signal('');
  readonly loading = signal(false);
  readonly error = signal(false);

  readonly subdivisions = signal<SubdivisionOption[]>([]);
  readonly subdivisionCode = signal('');
  readonly subdivisionName = signal('');
  readonly subdivisionsLoading = signal(false);

  private initialized = false;
  private subdivisionsSub: Subscription | null = null;

  initialize(): void {
    if (this.initialized) return;
    this.initialized = true;
    this.loading.set(true);
    this.error.set(false);

    // A returning visitor keeps their last choice, which also saves an IP lookup
    // (the lookup service is rate limited).
    const savedCode = this.readStorage(COUNTRY_KEY);
    const detectedCode$: Observable<string | null> = savedCode
      ? of(savedCode)
      : this.detectCountryCode();

    forkJoin({
      countries: this.configurationService.getAvailableCountries(),
      detectedCode: detectedCode$,
    })
      .pipe(
        catchError(() => {
          this.error.set(true);
          this.initialized = false;
          return EMPTY;
        }),
        finalize(() => this.loading.set(false)),
      )
      .subscribe(({ countries, detectedCode }) => {
        this.availableCountries.set(countries);

        // Only accept a country we actually have holiday data for
        const country =
          this.findCountry(countries, detectedCode) ??
          this.findCountry(countries, this.getBrowserRegion());

        if (country) {
          this.countryCode.set(country.countryCode);
          this.countryName.set(country.name);
          this.loadSubdivisions(country.countryCode);
        }
      });
  }

  selectCountry(country: CountryOption): void {
    if (country.countryCode === this.countryCode()) return;

    this.countryCode.set(country.countryCode);
    this.countryName.set(country.name);
    this.writeStorage(COUNTRY_KEY, country.countryCode);
    this.writeStorage(SUBDIVISION_KEY, '');
    this.clearSubdivision();
    this.loadSubdivisions(country.countryCode);
  }

  selectSubdivision(subdivision: SubdivisionOption | null): void {
    this.subdivisionCode.set(subdivision?.code ?? '');
    this.subdivisionName.set(subdivision?.name ?? '');
    this.writeStorage(SUBDIVISION_KEY, subdivision?.code ?? '');
  }

  retry(): void {
    this.initialized = false;
    this.initialize();
  }

  private detectCountryCode(): Observable<string | null> {
    return this.configurationService.getConfiguration().pipe(
      map((response) => response?.country_code ?? null),
      // The lookup can fail or be rate limited: fall back to the browser locale
      catchError(() => of(null)),
    );
  }

  private findCountry(countries: CountryOption[], code: string | null): CountryOption | null {
    if (!code) return null;
    const upper = code.toUpperCase();
    return countries.find((c) => c.countryCode.toUpperCase() === upper) ?? null;
  }

  /** Region part of the browser locale, e.g. "DE" for "de-DE". */
  private getBrowserRegion(): string | null {
    try {
      const languages = navigator.languages?.length ? navigator.languages : [navigator.language];
      for (const lang of languages) {
        const region = new Intl.Locale(lang).region;
        if (region) return region;
      }
    } catch {
      // Ignore: no usable locale
    }
    return null;
  }

  private loadSubdivisions(countryCode: string): void {
    // Drop a pending request for the previously selected country, otherwise a
    // late response would attach its regions to the new country.
    this.subdivisionsSub?.unsubscribe();
    this.subdivisionsSub = null;
    this.subdivisionsLoading.set(false);

    if (!COUNTRIES_WITH_REGIONAL_HOLIDAYS.has(countryCode)) return;

    this.subdivisionsLoading.set(true);
    this.subdivisionsSub = this.configurationService
      .getSubdivisions(countryCode)
      .pipe(finalize(() => this.subdivisionsLoading.set(false)))
      .subscribe((result) => {
        this.subdivisions.set(result);
        if (result.length > 0) {
          const savedCode = this.readStorage(SUBDIVISION_KEY);
          const selected = result.find((s) => s.code === savedCode) ?? result[0];
          this.subdivisionCode.set(selected.code);
          this.subdivisionName.set(selected.name);
        }
      });
  }

  private clearSubdivision(): void {
    this.subdivisions.set([]);
    this.subdivisionCode.set('');
    this.subdivisionName.set('');
  }

  private readStorage(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  private writeStorage(key: string, value: string): void {
    try {
      if (value) {
        localStorage.setItem(key, value);
      } else {
        localStorage.removeItem(key);
      }
    } catch {
      // Storage can be unavailable (private mode): the choice just isn't remembered
    }
  }
}
