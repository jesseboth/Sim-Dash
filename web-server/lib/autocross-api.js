const storage = require('./autocross-storage');
const mappings = require('./autocross-mappings');
const video = require('./autocross-video');
const relay = require('./relay');
const obs = require('./obs');
const videoExport = require('./video-export');
const videoRecorder = require('./video-recorder');

/**
 * Handle autocross API requests
 * All requests come through a single endpoint with an 'action' field
 */
async function handleRequest(data) {
    const { action } = data;

    const idError = checkIds(data);
    if (idError) {
        return { success: false, error: idError };
    }

    try {
        switch (action) {
            case 'getCourses':
                return handleGetCourses();

            case 'createCourse':
                return handleCreateCourse(data);

            case 'deleteCourse':
                return handleDeleteCourse(data);

            case 'getRuns':
                return handleGetRuns(data);

            case 'getRun':
                return handleGetRun(data);

            case 'saveRun':
                return handleSaveRun(data);

            case 'deleteRun':
                return handleDeleteRun(data);

            case 'deleteRunVideo':
                if (!data.courseId || !data.runId) {
                    return { success: false, error: 'courseId and runId are required' };
                }
                return storage.removeRunVideo(data.courseId, data.runId)
                    ? { success: true }
                    : { success: false, error: 'Failed to delete video or run not found' };

            case 'getVideoRecorderStatus':
                return { success: true, data: videoRecorder.getStatus() };

            case 'getVideoStatus':
                return { success: true, data: video.getStatus() };

            case 'setVideoRecord':
                return { success: true, data: video.setRecord(data.record) };

            case 'startVideoExport':
                if (!data.courseId || !data.runId) return { success: false, error: 'courseId and runId are required' };
                return { success: true, data: videoExport.startExport(data, Number(process.env.PORT) || 3000) };

            case 'getVideoExports': {
                const exports = {};
                for (const runId of data.runIds || []) {
                    const found = videoExport.currentExport(data.courseId, runId);
                    if (found) exports[runId] = found;
                }
                return { success: true, data: exports };
            }

            case 'videoExportStatus': {
                const job = videoExport.getExport(data.jobId);
                return job ? { success: true, data: job } : { success: false, error: 'Export not found' };
            }

            case 'cancelVideoExport':
                videoExport.cancelExport(data.jobId);
                return { success: true };

            case 'getVideoSettings':
                return { success: true, data: videoSettingsData() };

            case 'saveVideoSettings':
                video.saveObsSettings(data.obs || {});
                return { success: true, data: videoSettingsData() };

            case 'testObs': {
                const conn = video.obsConnection(data.obs);
                if (!conn.host) return { success: false, error: 'Type the OBS address' };
                try {
                    return { success: true, data: await obs.testConnection(conn) };
                } catch (err) {
                    return { success: true, data: { error: err.message } };
                }
            }

            case 'getTop10':
                return handleGetTop10(data);

            case 'updateRun':
                return handleUpdateRun(data);

            case 'exportRuns':
                return handleExportRuns(data);

            case 'importRuns':
                return handleImportRuns(data);

            case 'updateCones':
                return handleUpdateCones(data);

            case 'getCarNames':
                return handleGetCarNames(data);

            case 'getCarMappings':
                return handleGetCarMappings();

            case 'getTrackMappings':
                return handleGetTrackMappings();

            case 'setCarName':
                return handleSetCarName(data);

            case 'setTrackName':
                return handleSetTrackName(data);

            case 'getDrivers':
                return handleGetDrivers();

            case 'addDriver':
                return handleAddDriver(data);

            case 'removeDriver':
                return handleRemoveDriver(data);

            case 'renameDriver':
                return handleRenameDriver(data);

            case 'renameCourse':
                return handleRenameCourse(data);

            case 'archiveCourse':
                return handleArchiveCourse(data);

            case 'getSectors':
                return handleGetSectors(data);

            case 'saveSectors':
                return handleSaveSectors(data);

            default:
                return {
                    success: false,
                    error: `Unknown action: ${action}`
                };
        }
    } catch (error) {
        console.error('Autocross API error:', error);
        return {
            success: false,
            error: error.message
        };
    }
}

/**
 * Reject course and run IDs that are not plain names, because they become file paths
 */
function checkIds(data) {
    const { courseId, runId, runIds, runData } = data;

    if (courseId !== undefined && !storage.isValidId(courseId)) {
        return 'Invalid courseId';
    }
    if (runId !== undefined && !storage.isValidId(runId)) {
        return 'Invalid runId';
    }
    if (Array.isArray(runIds) && !runIds.every(storage.isValidId)) {
        return 'Invalid runId in runIds';
    }
    if (runData && runData.runId !== undefined && !storage.isValidId(runData.runId)) {
        return 'Invalid runData.runId';
    }
    return null;
}

// Everything the video settings dialog shows
function videoSettingsData() {
    return {
        obs: video.getObsSettings(),
        record: video.getStatus(),
        relay: relay.loadSettings(),
        relayStatus: relay.getStatus(),
        storage: video.getStorage(),
    };
}

/**
 * Get all courses
 */
function handleGetCourses() {
    const courses = storage.loadCoursesWithStats();
    return {
        success: true,
        data: courses
    };
}

/**
 * Create a new course
 */
function handleCreateCourse(data) {
    const { name, trackId } = data;

    if (!name) {
        return {
            success: false,
            error: 'Name is required'
        };
    }

    const course = storage.createCourse(name, trackId);

    if (!course) {
        return {
            success: false,
            error: 'Failed to create course'
        };
    }

    return {
        success: true,
        data: course
    };
}

/**
 * Delete a course
 */
function handleDeleteCourse(data) {
    const { courseId } = data;

    if (!courseId) {
        return {
            success: false,
            error: 'courseId is required'
        };
    }

    const result = storage.deleteCourse(courseId);

    if (!result) {
        return {
            success: false,
            error: 'Failed to delete course'
        };
    }

    return {
        success: true,
        data: { courseId }
    };
}

/**
 * Rename a course
 */
function handleRenameCourse(data) {
    const { courseId, name } = data;
    const trimmed = typeof name === 'string' ? name.trim() : '';

    if (!courseId || !trimmed) {
        return { success: false, error: 'courseId and name are required' };
    }

    const course = storage.renameCourse(courseId, trimmed);
    if (!course) {
        return { success: false, error: 'Failed to rename course' };
    }
    return { success: true, data: course };
}

/**
 * Archive a course
 */
function handleArchiveCourse(data) {
    const { courseId, carName, eventName } = data;

    if (!courseId || !carName || !eventName) {
        return {
            success: false,
            error: 'courseId, carName, and eventName are required'
        };
    }

    const result = storage.archiveCourse(courseId, carName, eventName);

    if (!result) {
        return {
            success: false,
            error: 'Failed to archive course'
        };
    }

    return {
        success: true,
        data: result
    };
}

/**
 * Get runs for a course with optional pagination
 */
function handleGetRuns(data) {
    const { courseId, limit, offset } = data;

    if (!courseId) {
        return {
            success: false,
            error: 'courseId is required'
        };
    }

    const runs = storage.loadRuns(courseId, limit, offset || 0);

    return {
        success: true,
        data: runs
    };
}

/**
 * Get a specific run with full telemetry
 */
function handleGetRun(data) {
    const { courseId, runId } = data;

    if (!courseId || !runId) {
        return {
            success: false,
            error: 'courseId and runId are required'
        };
    }

    // full: every sample (the MP4 export); else the display sample rate
    const run = data.full ? storage.getRun(courseId, runId) : storage.getRunForDisplay(courseId, runId);

    if (!run) {
        return {
            success: false,
            error: 'Run not found'
        };
    }

    return {
        success: true,
        data: run
    };
}

/**
 * Save a new run
 */
function handleSaveRun(data) {
    const { courseId, runData } = data;

    if (!courseId || !runData) {
        return {
            success: false,
            error: 'courseId and runData are required'
        };
    }

    // Validate run data
    if (!runData.lapTime || !runData.telemetry) {
        return {
            success: false,
            error: 'Run data must include lapTime and telemetry'
        };
    }

    const savedRun = storage.saveRun(courseId, runData);

    if (!savedRun) {
        return {
            success: false,
            error: 'Failed to save run'
        };
    }

    return {
        success: true,
        data: savedRun
    };
}

/**
 * Delete a run
 */
function handleDeleteRun(data) {
    const { courseId, runId } = data;

    if (!courseId || !runId) {
        return {
            success: false,
            error: 'courseId and runId are required'
        };
    }

    const result = storage.deleteRun(courseId, runId);

    if (!result) {
        return {
            success: false,
            error: 'Failed to delete run or run not found'
        };
    }

    return {
        success: true,
        data: { runId }
    };
}

/**
 * Get top 10 runs for a course
 */
function handleGetTop10(data) {
    const { courseId } = data;

    if (!courseId) {
        return {
            success: false,
            error: 'courseId is required'
        };
    }

    const top10 = storage.loadTop10(courseId);

    return {
        success: true,
        data: top10
    };
}

/**
 * Set the name, driver, car, class and notes of a run.
 * With carId, the car name is also used for all runs with that game car ID.
 */
function handleUpdateRun(data) {
    const { courseId, runId, name, driver, car, carClass, notes, carId } = data;

    if (!courseId || !runId) {
        return { success: false, error: 'courseId and runId are required' };
    }

    if (carId && car && !mappings.setCarName(carId, String(car).trim())) {
        return { success: false, error: 'Failed to save car name' };
    }

    const details = { name, driver, notes, carClass, car: carId ? '' : car };

    // A new driver name joins the driver list
    const driverName = String(driver || '').trim();
    if (driverName && !driverList().includes(driverName)) {
        mappings.saveDrivers([...driverList(), driverName]);
    }
    if (!storage.updateRunDetails(courseId, runId, details)) {
        return { success: false, error: 'Failed to update run or run not found' };
    }

    return { success: true, data: { runId } };
}

/**
 * Export runs (return run data for download)
 */
function handleExportRuns(data) {
    const { courseId, runIds } = data;

    if (!courseId || !runIds || !Array.isArray(runIds)) {
        return {
            success: false,
            error: 'courseId and runIds array are required'
        };
    }

    const runs = [];
    for (const runId of runIds) {
        const run = storage.getRun(courseId, runId);
        if (run) {
            runs.push(run);
        }
    }

    if (runs.length === 0) {
        return {
            success: false,
            error: 'No runs found to export'
        };
    }

    return {
        success: true,
        data: {
            exportDate: new Date().toISOString(),
            runs: runs
        }
    };
}

/**
 * Import runs from external source
 */
function handleImportRuns(data) {
    const { courseId, runs } = data;

    if (!courseId || !runs || !Array.isArray(runs)) {
        return {
            success: false,
            error: 'courseId and runs array are required'
        };
    }

    const importedRuns = [];
    const errors = [];

    for (const [index, runData] of runs.entries()) {
        try {
            // Validate basic run structure
            const lapTime = Number(runData.lapTime);
            if (!(lapTime > 0) || !runData.telemetry) {
                errors.push(`Invalid run data: missing lapTime or telemetry`);
                continue;
            }

            // Generate new runId to avoid conflicts (the index keeps ids unique within one import)
            const timestamp = Date.now();
            const randomSuffix = Math.floor(Math.random() * 1000);
            const newRunId = `run-${timestamp}-${index}-${randomSuffix}`;

            // Preserve custom name if it exists. Sector data belongs to the course, not the run.
            const { sectorTimes, sectors, ...runFields } = runData;
            const importedRun = {
                ...runFields,
                lapTime,
                cones: Math.max(0, Math.floor(Number(runData.cones) || 0)),
                runId: newRunId,
                courseId: courseId,
                timestamp: new Date().toISOString(),
                imported: true
            };

            const savedRun = storage.saveRun(courseId, importedRun);
            if (savedRun) {
                importedRuns.push(savedRun);
            } else {
                errors.push(`Failed to save run ${runData.runId || 'unknown'}`);
            }
        } catch (error) {
            errors.push(`Error importing run: ${error.message}`);
        }
    }

    return {
        success: true,
        data: {
            imported: importedRuns.length,
            runs: importedRuns,
            errors: errors
        }
    };
}

/**
 * Update cone penalty count for a run
 */
function handleUpdateCones(data) {
    const { courseId, runId, cones } = data;

    if (!courseId || !runId || cones === undefined) {
        return {
            success: false,
            error: 'courseId, runId, and cones are required'
        };
    }

    // Validate cones is a non-negative integer
    const conesNum = parseInt(cones, 10);
    if (isNaN(conesNum) || conesNum < 0) {
        return {
            success: false,
            error: 'cones must be a non-negative integer'
        };
    }

    const result = storage.updateCones(courseId, runId, conesNum);

    if (!result) {
        return {
            success: false,
            error: 'Failed to update cone count or run not found'
        };
    }

    return {
        success: true,
        data: { runId, cones: conesNum }
    };
}

/**
 * Get friendly names for a list of car ID hashes
 * Returns a map of { carId: name } for only the requested IDs
 */
function handleGetCarNames(data) {
    const { carIds } = data;

    if (!carIds || !Array.isArray(carIds)) {
        return { success: false, error: 'carIds array is required' };
    }

    const allMappings = mappings.getAllCarMappings();
    const result = {};
    for (const carId of carIds) {
        if (allMappings[carId]) {
            result[carId] = allMappings[carId];
        }
    }

    return { success: true, data: result };
}

/**
 * Get all car name mappings
 */
function handleGetCarMappings() {
    const carMappings = mappings.getAllCarMappings();
    return {
        success: true,
        data: carMappings
    };
}

/**
 * Get all track name mappings
 */
function handleGetTrackMappings() {
    const trackMappings = mappings.getAllTrackMappings();
    return {
        success: true,
        data: trackMappings
    };
}

/**
 * The driver list. The first time, it is made from the drivers of all runs.
 */
function driverList() {
    const drivers = mappings.loadDrivers();
    if (drivers) return drivers;
    const fromRuns = storage.loadCourses()
        .flatMap(course => storage.loadRuns(course.courseId).map(run => run.driver));
    return mappings.saveDrivers(fromRuns) || [];
}

function handleGetDrivers() {
    return { success: true, data: driverList() };
}

function handleAddDriver(data) {
    const name = String(data.name || '').trim();
    if (!name) return { success: false, error: 'name is required' };
    const list = mappings.saveDrivers([...driverList(), name]);
    return list ? { success: true, data: list } : { success: false, error: 'Failed to save drivers' };
}

/**
 * Remove a driver from the list. Runs keep their driver.
 */
function handleRemoveDriver(data) {
    const name = String(data.name || '').trim();
    const list = mappings.saveDrivers(driverList().filter(d => d !== name));
    return list ? { success: true, data: list } : { success: false, error: 'Failed to save drivers' };
}

/**
 * Rename a driver in the list and in all runs
 */
function handleRenameDriver(data) {
    const from = String(data.from || '').trim();
    const to = String(data.to || '').trim();
    if (!from || !to) return { success: false, error: 'from and to are required' };

    let runs = 0;
    for (const course of storage.loadCourses()) {
        for (const run of storage.loadRuns(course.courseId)) {
            if (run.driver === from && storage.updateRunDetails(course.courseId, run.runId, { driver: to })) runs++;
        }
    }
    const list = mappings.saveDrivers([...driverList().filter(d => d !== from), to]);
    return list ? { success: true, data: { drivers: list, runs } } : { success: false, error: 'Failed to save drivers' };
}

/**
 * Set a car name mapping
 */
function handleSetCarName(data) {
    const { carId, name } = data;

    if (!carId || !name) {
        return {
            success: false,
            error: 'carId and name are required'
        };
    }

    const result = mappings.setCarName(carId, name);

    if (!result) {
        return {
            success: false,
            error: 'Failed to save car name'
        };
    }

    return {
        success: true,
        data: { carId, name }
    };
}

/**
 * Set a track name mapping
 */
function handleSetTrackName(data) {
    const { trackId, name } = data;

    if (!trackId || !name) {
        return {
            success: false,
            error: 'trackId and name are required'
        };
    }

    const result = mappings.setTrackName(trackId, name);

    if (!result) {
        return {
            success: false,
            error: 'Failed to save track name'
        };
    }

    return {
        success: true,
        data: { trackId, name }
    };
}

/**
 * Get sectors for a course
 */
function handleGetSectors(data) {
    const { courseId } = data;
    if (!courseId) return { success: false, error: 'courseId is required' };
    return { success: true, data: storage.loadSectors(courseId) };
}

/**
 * Save sectors for a course
 */
function handleSaveSectors(data) {
    const { courseId, sectors } = data;
    if (!courseId || !Array.isArray(sectors)) {
        return { success: false, error: 'courseId and sectors array are required' };
    }
    const result = storage.saveSectors(courseId, sectors);
    if (!result) return { success: false, error: 'Failed to save sectors' };
    return { success: true, data: sectors };
}

module.exports = {
    handleRequest
};
