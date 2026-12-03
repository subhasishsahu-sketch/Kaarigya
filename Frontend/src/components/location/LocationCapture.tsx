import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  MapPin,
  Navigation,
  CheckCircle2,
  RefreshCw,
  Lock,
  AlertTriangle
} from 'lucide-react';
import { CreationLocation, PublicLocation, ArtisanProfile } from '../../types';
import { LocationMap } from './LocationMap';

interface LocationCaptureProps {
  artisan: ArtisanProfile;
  initialLocation?: CreationLocation;
  initialPublicLocation?: PublicLocation;
  onConfirmLocation: (loc: CreationLocation, pubLoc: PublicLocation) => void;
  onSkipLocation: () => void;
}

const formatTimestamp = (ms: number): string => {
  const date = new Date(ms);
  return (
    date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) +
    ', ' +
    date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  );
};

const formatCoordLabel = (lat: number, lng: number): string =>
  `${lat.toFixed(5)}°, ${lng.toFixed(5)}°`;

export const LocationCapture: React.FC<LocationCaptureProps> = ({
  artisan,
  initialLocation,
  initialPublicLocation,
  onConfirmLocation,
  onSkipLocation
}) => {
  const [currentLoc, setCurrentLoc] = useState<CreationLocation | undefined>(initialLocation);
  const [currentPublicLoc, setCurrentPublicLoc] = useState<PublicLocation | undefined>(initialPublicLocation);
  const [capturing, setCapturing] = useState<boolean>(false);
  const [gpsError, setGpsError] = useState<string | null>(null);

  const watchIdRef = useRef<number | null>(null);
  const lastGeocodedRef = useRef<{ lat: number; lng: number } | null>(null);
  const geocodeAbortRef = useRef<AbortController | null>(null);
  const isMountedRef = useRef<boolean>(true);

  const stopTracking = useCallback(() => {
    if (watchIdRef.current !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
    if (geocodeAbortRef.current) {
      geocodeAbortRef.current.abort();
      geocodeAbortRef.current = null;
    }
  }, []);

  const reverseGeocodeCoords = useCallback(async (lat: number, lng: number) => {
    const prev = lastGeocodedRef.current;
    if (prev && Math.abs(prev.lat - lat) < 0.002 && Math.abs(prev.lng - lng) < 0.002) {
      return;
    }
    lastGeocodedRef.current = { lat, lng };

    if (geocodeAbortRef.current) {
      geocodeAbortRef.current.abort();
    }
    const controller = new AbortController();
    geocodeAbortRef.current = controller;

    const timeoutId = window.setTimeout(() => controller.abort(), 4000);
    try {
      const response = await fetch(
        `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}`,
        {
          signal: controller.signal,
          headers: { Accept: 'application/json' }
        }
      );
      if (!response.ok) return;
      const data = await response.json();
      if (!isMountedRef.current) return;

      const addr = data?.address || {};
      const city =
        addr.city ||
        addr.town ||
        addr.village ||
        addr.suburb ||
        addr.hamlet ||
        '';
      const district = addr.state_district || addr.county || city || '';
      const state = addr.state || '';
      const country = addr.country || 'India';
      const areaParts = [city || district, state].filter(Boolean);
      const approximateArea =
        areaParts.length > 0 ? areaParts.join(', ') : formatCoordLabel(lat, lng);
      const resolvedAddress = data?.display_name || approximateArea;

      setCurrentLoc((prevLoc) =>
        prevLoc
          ? {
              ...prevLoc,
              address: resolvedAddress
            }
          : prevLoc
      );
      setCurrentPublicLoc({
        city: city || district || 'Live GPS',
        district: district || city || 'Live GPS',
        state,
        country,
        approximateArea,
        clusterName: areaParts[0] ? `${areaParts[0]} Craft Region` : 'Live GPS Origin'
      });
    } catch {
      // Non-blocking: coordinate-based location record remains active if reverse geocoding fails or times out
    } finally {
      window.clearTimeout(timeoutId);
    }
  }, []);

  const applyGpsPosition = useCallback(
    (position: GeolocationPosition) => {
      if (!isMountedRef.current) return;

      const lat = Number(position.coords.latitude.toFixed(6));
      const lng = Number(position.coords.longitude.toFixed(6));
      const accuracy = Math.round(position.coords.accuracy) || 15;
      const timestamp = formatTimestamp(position.timestamp || Date.now());
      const coordLabel = formatCoordLabel(lat, lng);

      setCurrentLoc((prevLoc) => ({
        latitude: lat,
        longitude: lng,
        accuracy,
        timestamp,
        address:
          prevLoc?.address &&
          lastGeocodedRef.current &&
          Math.abs(lastGeocodedRef.current.lat - lat) < 0.002 &&
          Math.abs(lastGeocodedRef.current.lng - lng) < 0.002
            ? prevLoc.address
            : `Live GPS (${coordLabel})`,
        isSimulated: false
      }));

      setCurrentPublicLoc((prevPub) => {
        if (
          prevPub &&
          lastGeocodedRef.current &&
          Math.abs(lastGeocodedRef.current.lat - lat) < 0.002 &&
          Math.abs(lastGeocodedRef.current.lng - lng) < 0.002
        ) {
          return prevPub;
        }
        return {
          city: '',
          district: '',
          state: '',
          country: '',
          approximateArea: coordLabel,
          clusterName: 'Live GPS Origin'
        };
      });

      setGpsError(null);
      setCapturing(false);
      void reverseGeocodeCoords(lat, lng);
    },
    [reverseGeocodeCoords]
  );

  const handleGpsError = useCallback((error: GeolocationPositionError) => {
    if (!isMountedRef.current) return;
    setCapturing(false);

    if (error.code === error.PERMISSION_DENIED) {
      setGpsError('Location permission was denied. Please allow browser GPS access to record your live creation location.');
    } else if (error.code === error.POSITION_UNAVAILABLE) {
      setGpsError('Live GPS signal is currently unavailable on this device.');
    } else if (error.code === error.TIMEOUT) {
      setGpsError('GPS lookup timed out. Tap "Re-detect GPS" to try again.');
    } else {
      setGpsError('Unable to detect live GPS location.');
    }
  }, []);

  const startLiveGPS = useCallback(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGpsError('Geolocation is not supported by your browser.');
      setCapturing(false);
      return;
    }

    stopTracking();
    setCapturing(true);
    setGpsError(null);

    const options: PositionOptions = {
      enableHighAccuracy: true,
      timeout: 12000,
      maximumAge: 0
    };

    navigator.geolocation.getCurrentPosition(applyGpsPosition, handleGpsError, options);
    watchIdRef.current = navigator.geolocation.watchPosition(
      applyGpsPosition,
      handleGpsError,
      options
    );
  }, [applyGpsPosition, handleGpsError, stopTracking]);

  useEffect(() => {
    isMountedRef.current = true;
    startLiveGPS();

    return () => {
      isMountedRef.current = false;
      stopTracking();
    };
  }, [startLiveGPS, stopTracking]);

  const handleConfirm = () => {
    if (!currentLoc) return;
    const coordLabel = formatCoordLabel(currentLoc.latitude, currentLoc.longitude);
    const resolvedPublicLoc: PublicLocation = currentPublicLoc || {
      city: '',
      district: '',
      state: '',
      country: '',
      approximateArea: currentLoc.address || coordLabel,
      clusterName: 'Live GPS Origin'
    };
    onConfirmLocation(currentLoc, resolvedPublicLoc);
  };

  return (
    <div className="space-y-6 animate-fade-in max-w-2xl mx-auto">
      {/* Header */}
      <div className="text-center sm:text-left space-y-1">
        <div className="inline-flex items-center space-x-1.5 px-3 py-1 rounded-full bg-[#5D634C]/10 text-[#5D634C] text-[10px] font-bold uppercase tracking-wider mb-1">
          <MapPin className="w-3.5 h-3.5" />
          <span>Step 4: Live Creation Provenance</span>
        </div>
        <h2 className="font-serif italic text-2xl sm:text-3xl font-bold text-[#2C2E29]">
          Where was this product made?
        </h2>
        <p className="text-xs sm:text-sm text-[#73776A]">
          Your live device GPS coordinates are recorded automatically to verify where this piece was crafted.
        </p>
      </div>

      {/* Privacy Guarantee Banner */}
      <div className="p-4 rounded-2xl bg-[#FAF8F5] border border-[#DCD7CF] flex items-start space-x-3.5">
        <div className="w-8 h-8 rounded-full bg-[#5D634C]/10 text-[#5D634C] flex items-center justify-center shrink-0 mt-0.5">
          <Lock className="w-4 h-4" />
        </div>
        <div className="space-y-1 text-xs text-[#2C2E29]">
          <div className="font-bold text-[#2C2E29] flex items-center space-x-2">
            <span>Location Privacy Protected</span>
            <span className="text-[10px] font-normal text-[#5D634C] bg-[#5D634C]/10 px-2 py-0.5 rounded-full">Consent-Based</span>
          </div>
          <p className="text-[#73776A] leading-relaxed">
            We only use your live GPS location to record product provenance. Your exact home or workshop coordinates will <strong>never</strong> be publicly displayed to buyers. Buyers only see the approximate region (e.g., <em>{currentPublicLoc?.approximateArea || 'your district & state'}</em>).
          </p>
          <p className="text-[11px] text-[#BC8E6D] font-medium pt-0.5">
            ℹ Note: Location supports the product&apos;s provenance — it does not prove authenticity by itself.
          </p>
        </div>
      </div>

      {/* Live GPS Resolution / Map View */}
      {!currentLoc ? (
        <div className="bg-white border border-black/[0.03] rounded-[32px] p-6 sm:p-8 space-y-6 text-center craft-shadow-subtle">
          <div className="w-16 h-16 rounded-full bg-[#5D634C]/10 text-[#5D634C] flex items-center justify-center mx-auto">
            {gpsError ? (
              <AlertTriangle className="w-8 h-8 text-[#BC8E6D]" />
            ) : (
              <Navigation className="w-8 h-8 animate-pulse" />
            )}
          </div>

          <div className="space-y-2 max-w-md mx-auto">
            <h3 className="font-serif italic text-xl font-bold text-[#2C2E29]">
              {capturing ? 'Detecting Live GPS Location...' : 'Live GPS Location Required'}
            </h3>
            <p className="text-xs text-[#73776A] leading-relaxed">
              {gpsError ||
                'Allow location access in your browser so your live coordinates and map view update automatically.'}
            </p>
          </div>

          <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
            <button
              type="button"
              onClick={startLiveGPS}
              disabled={capturing}
              className="w-full sm:w-auto px-7 py-3.5 bg-[#5D634C] text-[#FAF8F5] text-xs font-semibold rounded-full hover:bg-[#4A4F3C] transition-all shadow-xs flex items-center justify-center space-x-2 cursor-pointer disabled:opacity-60"
            >
              {capturing ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  <span>Detecting Location...</span>
                </>
              ) : (
                <>
                  <MapPin className="w-4 h-4" />
                  <span>Allow Location Access</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={onSkipLocation}
              className="w-full sm:w-auto px-6 py-3.5 bg-white border border-[#DCD7CF] text-[#73776A] text-xs font-semibold rounded-full hover:bg-[#FAF8F5] transition-colors cursor-pointer"
            >
              Skip for now
            </button>
          </div>
        </div>
      ) : (
        <div className="bg-white border border-black/[0.03] rounded-[32px] p-6 sm:p-8 space-y-6 craft-shadow-subtle animate-fade-in">
          {/* Auto-Moving Map Preview */}
          <LocationMap
            location={currentLoc}
            publicLocation={currentPublicLoc}
            artisanName={artisan.name}
            clusterName={currentPublicLoc?.clusterName}
            isBuyerFacing={false}
          />

          {/* Live Location Record Metadata Card */}
          <div className="p-4 sm:p-5 rounded-2xl bg-[#FAF8F5] border border-black/[0.03] space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <span className="w-2.5 h-2.5 rounded-full bg-[#5D634C] animate-ping" />
                <span className="text-xs font-bold text-[#5D634C] uppercase tracking-wider">
                  ✓ Live GPS Location Recorded
                </span>
              </div>
              <span className="text-[10px] text-[#73776A] font-mono">
                Live Device GPS
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs pt-1">
              <div>
                <span className="text-[10px] text-[#73776A] uppercase font-bold tracking-wider block">
                  Resolved Address / Region
                </span>
                <span className="font-bold text-[#2C2E29] text-sm break-words">
                  {currentLoc.address || currentPublicLoc?.approximateArea || formatCoordLabel(currentLoc.latitude, currentLoc.longitude)}
                </span>
              </div>

              <div>
                <span className="text-[10px] text-[#73776A] uppercase font-bold tracking-wider block">
                  Live Coordinates
                </span>
                <span className="font-mono font-bold text-[#2C2E29]">
                  {formatCoordLabel(currentLoc.latitude, currentLoc.longitude)}
                </span>
              </div>

              <div>
                <span className="text-[10px] text-[#73776A] uppercase font-bold tracking-wider block">
                  Accuracy Range
                </span>
                <span className="font-bold text-[#2C2E29]">±{currentLoc.accuracy} meters</span>
              </div>

              <div>
                <span className="text-[10px] text-[#73776A] uppercase font-bold tracking-wider block">
                  Recorded At
                </span>
                <span className="font-mono text-[#2C2E29]">{currentLoc.timestamp}</span>
              </div>
            </div>

            {gpsError && (
              <p className="text-[11px] text-[#BC8E6D] bg-[#BC8E6D]/10 p-2.5 rounded-xl">
                {gpsError}
              </p>
            )}
          </div>

          {/* Action Buttons */}
          <div className="pt-2 border-t border-[#E8E4DD] flex flex-col sm:flex-row items-center justify-between gap-3">
            <div className="flex items-center space-x-2 w-full sm:w-auto">
              <button
                type="button"
                onClick={startLiveGPS}
                disabled={capturing}
                className="px-4 py-2.5 text-xs text-[#5D634C] border border-[#5D634C]/30 rounded-full hover:bg-[#5D634C]/10 transition-colors flex items-center justify-center space-x-1.5 w-full sm:w-auto cursor-pointer disabled:opacity-60"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${capturing ? 'animate-spin' : ''}`} />
                <span>{capturing ? 'Updating GPS...' : 'Re-detect GPS'}</span>
              </button>
            </div>

            <div className="flex items-center space-x-2 w-full sm:w-auto justify-end">
              <button
                type="button"
                onClick={onSkipLocation}
                className="px-4 py-2.5 text-xs text-[#73776A] hover:text-[#2C2E29] cursor-pointer"
              >
                Skip
              </button>

              <button
                type="button"
                onClick={handleConfirm}
                className="px-6 py-3 bg-[#5D634C] text-[#FAF8F5] text-xs font-semibold rounded-full hover:bg-[#4A4F3C] transition-all shadow-xs flex items-center justify-center space-x-2 cursor-pointer w-full sm:w-auto"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>Use This Location &amp; Continue</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
