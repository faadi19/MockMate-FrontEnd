import { useState, useEffect, useRef, useCallback } from 'react';
import { loadFaceApiModels, verifyFace } from '../utils/faceVerification';

interface UseFaceVerificationConfig {
    enabled: boolean;
    videoElement: HTMLVideoElement | null;
    checkIntervalMs?: number;
    pauseIdentityCheck?: boolean; // Skip identity check (e.g. when distracted)
    disableIdentityMatching?: boolean; // Skip identity verification entirely (Presence only)
}

export type VerificationStatus = 'SUCCESS' | 'NO_FACE' | 'WRONG_FACE' | 'MULTI_FACE' | 'CAMERA_OFF' | 'ERROR';

declare const faceapi: any;

export function useFaceVerification({
    enabled,
    videoElement,
    checkIntervalMs = 2000,
    pauseIdentityCheck = false,
    disableIdentityMatching = false,
}: UseFaceVerificationConfig) {
    const [isModelsLoaded, setIsModelsLoaded] = useState(false);
    const [isVerifying, setIsVerifying] = useState(false);
    const [mismatchCount, setMismatchCount] = useState(0);
    const [error, setError] = useState<string | null>(null);
    const [isVerified, setIsVerified] = useState(false);
    const [multipleFacesDetected, setMultipleFacesDetected] = useState(false);
    const [noFaceDetected, setNoFaceDetected] = useState(false);
    const [isCameraOff, setIsCameraOff] = useState(false);
    const [isWrongFaceDetected, setIsWrongFaceDetected] = useState(false);

    const lastCheckTimeRef = useRef<number>(0);
    const isInitializingRef = useRef(false);

    // Load models on mount
    useEffect(() => {
        if (isInitializingRef.current) return;
        isInitializingRef.current = true;

        const init = async () => {
            const success = await loadFaceApiModels();
            if (success) {
                setIsModelsLoaded(true);
            } else {
                setError('Failed to load face verification models');
            }
        };
        init();
    }, []);

    /**
     * Perform a single verification check
     * Returns a VerificationStatus
     */
    const performVerification = useCallback(async (): Promise<VerificationStatus> => {
        if (!isModelsLoaded || isVerifying || typeof faceapi === 'undefined') return 'ERROR';

        // Check for camera status
        if (!videoElement || videoElement.readyState < 2) {
            setIsCameraOff(true);
            setIsVerified(false);
            return 'CAMERA_OFF';
        }

        const stream = videoElement.srcObject as MediaStream;
        if (stream) {
            const tracks = stream.getVideoTracks();
            if (tracks.length === 0 || tracks.some(t => !t.enabled || t.muted || t.readyState === 'ended')) {
                setIsCameraOff(true);
                setIsVerified(false);
                return 'CAMERA_OFF';
            }
        } else {
            setIsCameraOff(true);
            setIsVerified(false);
            return 'CAMERA_OFF';
        }

        setIsCameraOff(false);

        try {
            setIsVerifying(true);

            // 1. Detect ALL faces to handle multiple persons in frame
            // If identity matching is disabled, we skip descriptor generation for performance
            const detections = disableIdentityMatching
                ? await faceapi.detectAllFaces(videoElement).withFaceLandmarks()
                : await faceapi.detectAllFaces(videoElement).withFaceLandmarks().withFaceDescriptors();

            if (detections.length === 0) {
                setIsVerified(false);
                setMultipleFacesDetected(false);
                setNoFaceDetected(true);
                setIsWrongFaceDetected(false);
                return 'NO_FACE';
            }

            if (detections.length > 1) {
                setMultipleFacesDetected(true);
                setNoFaceDetected(false);
                setIsVerified(false);
                setIsWrongFaceDetected(false);
                return 'MULTI_FACE';
            }

            // Exactly one face detected
            setMultipleFacesDetected(false);
            setNoFaceDetected(false);

            // 2. Presence-Only Mode: If identity matching is disabled, we stop here
            if (disableIdentityMatching) {
                setIsVerified(true);
                setIsWrongFaceDetected(false);
                return 'SUCCESS';
            }

            // 3. Identity Matching Mode: Check if matching is paused (e.g. user distracted)
            if (pauseIdentityCheck) {
                setIsVerified(true);
                setIsWrongFaceDetected(false);
                return 'SUCCESS';
            }

            // 4. Full Identity Verification
            const embedding = detections[0].descriptor;
            const result = await verifyFace(embedding);

            if (result.verified) {
                setMismatchCount(0);
                setIsVerified(true);
                setIsWrongFaceDetected(false);
                return 'SUCCESS';
            } else {
                setMismatchCount((prev) => prev + 1);
                setIsVerified(false);
                setIsWrongFaceDetected(true);
                return 'WRONG_FACE';
            }
        } catch (err: any) {
            console.error('Face verification error:', err);
            return 'ERROR';
        } finally {
            setIsVerifying(false);
        }
    }, [videoElement, isModelsLoaded, isVerifying, pauseIdentityCheck, disableIdentityMatching]);

    // Continuous verification loop
    useEffect(() => {
        if (!enabled || !isModelsLoaded || !videoElement) return;

        const interval = setInterval(() => {
            const now = Date.now();
            if (now - lastCheckTimeRef.current >= checkIntervalMs) {
                lastCheckTimeRef.current = now;
                performVerification();
            }
        }, 500);

        return () => clearInterval(interval);
    }, [enabled, isModelsLoaded, videoElement, checkIntervalMs, performVerification]);

    return {
        isModelsLoaded,
        isVerifying,
        mismatchCount,
        error,
        isVerified,
        multipleFacesDetected,
        noFaceDetected,
        isCameraOff,
        isWrongFaceDetected,
        performVerification,
        setMismatchCount,
    };
}
