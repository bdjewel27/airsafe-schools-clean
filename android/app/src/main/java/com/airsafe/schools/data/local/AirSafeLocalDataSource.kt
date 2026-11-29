package com.airsafe.schools.data.local

import com.airsafe.schools.data.local.datastore.AirSafeDataStore
import com.airsafe.schools.data.local.datastore.AirSafePreferencesStore
import com.airsafe.schools.data.local.room.dao.ActivityNoteDao
import com.airsafe.schools.data.local.room.dao.DecisionDao
import com.airsafe.schools.data.local.room.dao.SensorSiteDao
import com.airsafe.schools.data.local.room.dao.UserSessionDao
import com.airsafe.schools.data.local.room.entity.ActivityNoteEntity
import com.airsafe.schools.data.local.room.entity.DecisionEntity
import com.airsafe.schools.data.local.room.entity.SensorSiteEntity
import com.airsafe.schools.data.local.room.entity.UserSessionEntity
import com.airsafe.schools.data.local.security.EncryptedTokenStore
import com.airsafe.schools.data.model.DecisionResponse
import com.airsafe.schools.data.model.NoteItemDto
import com.airsafe.schools.data.model.SensorSite
import com.airsafe.schools.data.model.UserSession
import com.airsafe.schools.data.model.calculateDataAgeMinutes
import com.airsafe.schools.data.model.parseTimestampToEpochMs
import com.airsafe.schools.util.AppLog
import com.google.gson.Gson
import com.google.gson.reflect.TypeToken
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import javax.inject.Inject
import javax.inject.Singleton

interface AirSafeLocalDataSource {
    suspend fun saveDecision(decision: DecisionResponse)

    suspend fun getDecision(schoolId: String): DecisionResponse?

    suspend fun saveUserSession(session: UserSession)

    suspend fun getUserSession(email: String): UserSession?

    suspend fun getActiveUserSession(): UserSession? = null

    suspend fun migrateLegacySessions() {}

    suspend fun saveSensorSites(
        schoolId: String,
        sites: List<SensorSite>,
    )

    suspend fun getSensorSites(schoolId: String): List<SensorSite>?

    suspend fun saveNotes(
        schoolId: String,
        notes: List<NoteItemDto>,
    )

    suspend fun getNotes(schoolId: String): List<NoteItemDto>?

    suspend fun clearUserSessions()

    suspend fun clearAll()
}

@Singleton
class AirSafeLocalDataSourceImpl internal constructor(
    private val decisionDao: DecisionDao,
    private val userSessionDao: UserSessionDao,
    private val sensorSiteDao: SensorSiteDao,
    private val activityNoteDao: ActivityNoteDao,
    private val preferencesStore: AirSafePreferencesStore,
    private val encryptedTokenStore: EncryptedTokenStore,
) : AirSafeLocalDataSource {
    @Inject
    constructor(
        decisionDao: DecisionDao,
        userSessionDao: UserSessionDao,
        sensorSiteDao: SensorSiteDao,
        activityNoteDao: ActivityNoteDao,
        dataStore: AirSafeDataStore,
        encryptedTokenStore: EncryptedTokenStore,
    ) : this(
        decisionDao = decisionDao,
        userSessionDao = userSessionDao,
        sensorSiteDao = sensorSiteDao,
        activityNoteDao = activityNoteDao,
        preferencesStore = dataStore,
        encryptedTokenStore = encryptedTokenStore,
    )

    companion object {
        private const val TAG = "AirSafeLocalDS"
        private const val USER_SESSION_PREF_PREFIX = "cached_user_session_"
        private const val ACTIVE_SESSION_EMAIL_KEY = "active_user_session_email"
    }

    private val gson = Gson()
    private val migrationMutex = Mutex()

    override suspend fun saveDecision(decision: DecisionResponse) {
        val sId = decision.schoolId ?: return
        try {
            val nowMs = System.currentTimeMillis()
            val liveAge = calculateDataAgeMinutes(decision.lastUpdated, decision.dataAgeMinutes, nowMs)
            val staleFlag = (decision.isStale == true) || liveAge == null || liveAge > 90
            val normalized = decision.copy(dataAgeMinutes = liveAge, isStale = staleFlag)
            val json = gson.toJson(normalized)
            val entity =
                DecisionEntity(
                    schoolId = sId,
                    jsonData = json,
                    status = normalized.status,
                    decision = normalized.decision,
                    dataAgeMinutes = liveAge,
                    isStale = if (staleFlag) 1 else 0,
                    updatedAtMs = nowMs,
                )
            decisionDao.insertDecision(entity)
            preferencesStore.saveStringPreference("cached_decision_$sId", json)
            AppLog.d(TAG, "Persisted decision for $sId to Room & DataStore.")
        } catch (e: Exception) {
            AppLog.e(TAG, "Failed to persist decision to Room/DataStore: ${e.message}", e)
        }
    }

    override suspend fun getDecision(schoolId: String): DecisionResponse? {
        return try {
            val nowMs = System.currentTimeMillis()
            val entity = decisionDao.getDecision(schoolId)
            val rawJson = entity?.jsonData ?: preferencesStore.getStringPreference("cached_decision_$schoolId")
            if (rawJson.isNullOrBlank()) {
                return null
            }
            val parsed = gson.fromJson(rawJson, DecisionResponse::class.java) ?: return null
            val hasTimestamp = parseTimestampToEpochMs(parsed.lastUpdated) != null
            if (hasTimestamp) {
                parsed.sanitized(nowMs)
            } else if (parsed.dataAgeMinutes != null && parsed.dataAgeMinutes >= 0 && entity != null) {
                val elapsedSinceCacheMins = ((nowMs - entity.updatedAtMs).coerceAtLeast(0L) / 60_000L).toInt()
                val advancedAge = parsed.dataAgeMinutes + elapsedSinceCacheMins
                parsed.copy(
                    dataAgeMinutes = advancedAge,
                    isStale = (parsed.isStale == true) || advancedAge > 90,
                ).sanitized(nowMs)
            } else {
                parsed.copy(
                    dataAgeMinutes = null,
                    isStale = true,
                ).sanitized(nowMs)
            }
        } catch (e: Exception) {
            AppLog.e(TAG, "Failed to retrieve decision from Room/DataStore: ${e.message}", e)
            null
        }
    }

    override suspend fun saveUserSession(session: UserSession) {
        try {
            val normalizedEmail = session.email.trim().lowercase()
            val rawToken = session.token?.takeIf { it.isNotBlank() }
            if (rawToken != null) {
                encryptedTokenStore.saveToken(normalizedEmail, rawToken)
            } else {
                encryptedTokenStore.clearToken(normalizedEmail)
            }
            // P2-07: Never write plaintext auth tokens to Room SQLite or unencrypted DataStore.
            val metadataOnly = session.copy(email = session.email.trim(), token = null)
            val json = gson.toJson(metadataOnly)
            val entity =
                UserSessionEntity(
                    email = normalizedEmail,
                    jsonData = json,
                    updatedAtMs = System.currentTimeMillis(),
                )
            userSessionDao.insertSession(entity)
            preferencesStore.saveStringPreference("$USER_SESSION_PREF_PREFIX$normalizedEmail", json)
            if (rawToken != null) {
                preferencesStore.saveStringPreference(ACTIVE_SESSION_EMAIL_KEY, normalizedEmail)
            } else {
                preferencesStore.removePreferencesWithPrefix(ACTIVE_SESSION_EMAIL_KEY)
            }
            AppLog.d(TAG, "Persisted session metadata for $normalizedEmail (token encrypted via Android Keystore).")
        } catch (e: Exception) {
            AppLog.e(TAG, "Failed to persist session securely: ${e.message}", e)
        }
    }

    override suspend fun getUserSession(email: String): UserSession? {
        return try {
            val normalizedEmail = email.trim().lowercase()
            migrateLegacySessions()
            val entity = userSessionDao.getSession(normalizedEmail)
            val entityParsed =
                entity?.jsonData?.let {
                    gson.fromJson(it, UserSession::class.java)
                }
            val prefJson = preferencesStore.getStringPreference("$USER_SESSION_PREF_PREFIX$normalizedEmail")
            val prefParsed =
                if (!prefJson.isNullOrBlank()) {
                    gson.fromJson(prefJson, UserSession::class.java)
                } else {
                    null
                }

            val metadataSession = (entityParsed ?: prefParsed)?.copy(token = null) ?: return null
            val legacyPlaintextToken =
                entityParsed?.token?.takeIf { it.isNotBlank() }
                    ?: prefParsed?.token?.takeIf { it.isNotBlank() }

            if (legacyPlaintextToken != null) {
                if (!encryptedTokenStore.hasToken(normalizedEmail)) {
                    encryptedTokenStore.saveToken(normalizedEmail, legacyPlaintextToken)
                }
                val scrubbedJson = gson.toJson(metadataSession)
                userSessionDao.insertSession(
                    UserSessionEntity(
                        email = normalizedEmail,
                        jsonData = scrubbedJson,
                        updatedAtMs = entity?.updatedAtMs ?: System.currentTimeMillis(),
                    ),
                )
                preferencesStore.saveStringPreference("$USER_SESSION_PREF_PREFIX$normalizedEmail", scrubbedJson)
            }

            val decryptedToken = encryptedTokenStore.getToken(normalizedEmail)
            metadataSession.copy(token = decryptedToken)
        } catch (e: Exception) {
            AppLog.e(TAG, "Failed to retrieve session securely: ${e.message}", e)
            null
        }
    }

    override suspend fun getActiveUserSession(): UserSession? {
        return try {
            migrateLegacySessions()
            val storedActiveEmail =
                preferencesStore.getStringPreference(ACTIVE_SESSION_EMAIL_KEY)
                    ?.trim()
                    ?.lowercase()
                    ?.takeIf { it.isNotBlank() }
            val fallbackEmail =
                if (storedActiveEmail == null) {
                    userSessionDao.getAllSessions()
                        .maxByOrNull { it.updatedAtMs }
                        ?.email
                        ?.trim()
                        ?.lowercase()
                        ?.takeIf { it.isNotBlank() }
                        ?: preferencesStore.getKeysWithPrefix(USER_SESSION_PREF_PREFIX)
                            .firstOrNull()
                            ?.removePrefix(USER_SESSION_PREF_PREFIX)
                            ?.trim()
                            ?.lowercase()
                            ?.takeIf { it.isNotBlank() }
                } else {
                    null
                }
            val targetEmail = storedActiveEmail ?: fallbackEmail ?: return null
            val restored = getUserSession(targetEmail) ?: return null
            if (restored.token.isNullOrBlank()) {
                return null
            }
            if (storedActiveEmail == null) {
                preferencesStore.saveStringPreference(ACTIVE_SESSION_EMAIL_KEY, targetEmail)
            }
            restored
        } catch (e: Exception) {
            AppLog.e(TAG, "Failed to restore active session securely: ${e.message}", e)
            null
        }
    }

    override suspend fun migrateLegacySessions() {
        migrationMutex.withLock {
            try {
                val existingEntities = userSessionDao.getAllSessions()
                for (entity in existingEntities) {
                    val parsed = gson.fromJson(entity.jsonData, UserSession::class.java) ?: continue
                    val normalizedEmail = parsed.email.ifBlank { entity.email }.trim().lowercase()
                    val legacyToken = parsed.token?.takeIf { it.isNotBlank() }
                    if (legacyToken != null) {
                        if (!encryptedTokenStore.hasToken(normalizedEmail)) {
                            encryptedTokenStore.saveToken(normalizedEmail, legacyToken)
                        }
                        val scrubbedJson = gson.toJson(parsed.copy(token = null))
                        userSessionDao.insertSession(
                            UserSessionEntity(
                                email = normalizedEmail,
                                jsonData = scrubbedJson,
                                updatedAtMs = entity.updatedAtMs,
                            ),
                        )
                        preferencesStore.saveStringPreference("$USER_SESSION_PREF_PREFIX$normalizedEmail", scrubbedJson)
                        AppLog.d(TAG, "Migrated legacy plaintext Room token for $normalizedEmail to Keystore.")
                    }
                }

                val prefKeys = preferencesStore.getKeysWithPrefix(USER_SESSION_PREF_PREFIX)
                for (prefKey in prefKeys) {
                    val rawJson = preferencesStore.getStringPreference(prefKey) ?: continue
                    val parsed = gson.fromJson(rawJson, UserSession::class.java) ?: continue
                    val normalizedEmail =
                        parsed.email
                            .ifBlank { prefKey.removePrefix(USER_SESSION_PREF_PREFIX) }
                            .trim()
                            .lowercase()
                    val legacyToken = parsed.token?.takeIf { it.isNotBlank() }
                    if (legacyToken != null) {
                        if (!encryptedTokenStore.hasToken(normalizedEmail)) {
                            encryptedTokenStore.saveToken(normalizedEmail, legacyToken)
                        }
                        val scrubbedJson = gson.toJson(parsed.copy(token = null))
                        preferencesStore.saveStringPreference(prefKey, scrubbedJson)
                        AppLog.d(TAG, "Migrated legacy plaintext DataStore token for $normalizedEmail to Keystore.")
                    }
                }
            } catch (e: Exception) {
                AppLog.e(TAG, "Failed during legacy session migration: ${e.message}", e)
            }
        }
    }

    override suspend fun saveSensorSites(
        schoolId: String,
        sites: List<SensorSite>,
    ) {
        try {
            val json = gson.toJson(sites)
            val entity =
                SensorSiteEntity(
                    schoolId = schoolId,
                    jsonData = json,
                    updatedAtMs = System.currentTimeMillis(),
                )
            sensorSiteDao.insertSites(entity)
            preferencesStore.saveStringPreference("cached_sensor_sites_$schoolId", json)
            AppLog.d(TAG, "Persisted ${sites.size} sensor sites for $schoolId to Room & DataStore.")
        } catch (e: Exception) {
            AppLog.e(TAG, "Failed to persist sensor sites to Room/DataStore: ${e.message}", e)
        }
    }

    override suspend fun getSensorSites(schoolId: String): List<SensorSite>? {
        return try {
            val entity = sensorSiteDao.getSites(schoolId)
            if (entity != null) {
                val type = object : TypeToken<List<SensorSite>>() {}.type
                gson.fromJson<List<SensorSite>>(entity.jsonData, type)
            } else {
                val json = preferencesStore.getStringPreference("cached_sensor_sites_$schoolId")
                if (!json.isNullOrBlank()) {
                    val type = object : TypeToken<List<SensorSite>>() {}.type
                    gson.fromJson<List<SensorSite>>(json, type)
                } else {
                    null
                }
            }
        } catch (e: Exception) {
            AppLog.e(TAG, "Failed to retrieve sensor sites from Room/DataStore: ${e.message}", e)
            null
        }
    }

    override suspend fun saveNotes(
        schoolId: String,
        notes: List<NoteItemDto>,
    ) {
        try {
            val json = gson.toJson(notes)
            val entity =
                ActivityNoteEntity(
                    schoolId = schoolId,
                    jsonData = json,
                    updatedAtMs = System.currentTimeMillis(),
                )
            activityNoteDao.insertNotes(entity)
            preferencesStore.saveStringPreference("cached_notes_$schoolId", json)
            AppLog.d(TAG, "Persisted ${notes.size} notes for $schoolId to Room & DataStore.")
        } catch (e: Exception) {
            AppLog.e(TAG, "Failed to persist notes to Room/DataStore: ${e.message}", e)
        }
    }

    override suspend fun getNotes(schoolId: String): List<NoteItemDto>? {
        return try {
            val entity = activityNoteDao.getNotes(schoolId)
            if (entity != null) {
                val type = object : TypeToken<List<NoteItemDto>>() {}.type
                gson.fromJson<List<NoteItemDto>>(entity.jsonData, type)
            } else {
                val json = preferencesStore.getStringPreference("cached_notes_$schoolId")
                if (!json.isNullOrBlank()) {
                    val type = object : TypeToken<List<NoteItemDto>>() {}.type
                    gson.fromJson<List<NoteItemDto>>(json, type)
                } else {
                    null
                }
            }
        } catch (e: Exception) {
            AppLog.e(TAG, "Failed to retrieve notes from Room/DataStore: ${e.message}", e)
            null
        }
    }

    override suspend fun clearUserSessions() {
        try {
            userSessionDao.clearSessions()
            preferencesStore.removePreferencesWithPrefix(USER_SESSION_PREF_PREFIX)
            preferencesStore.removePreferencesWithPrefix(ACTIVE_SESSION_EMAIL_KEY)
            encryptedTokenStore.clearAllTokens()
            AppLog.d(TAG, "Cleared user sessions from Room, DataStore, and encrypted token store.")
        } catch (e: Exception) {
            AppLog.e(TAG, "Failed to clear user sessions: ${e.message}", e)
        }
    }

    override suspend fun clearAll() {
        try {
            decisionDao.clearDecisions()
            userSessionDao.clearSessions()
            sensorSiteDao.clearSites()
            activityNoteDao.clearNotes()
            preferencesStore.clearAll()
            encryptedTokenStore.clearAllTokens()
            AppLog.d(TAG, "Cleared all Room, DataStore, and encrypted token stores.")
        } catch (e: Exception) {
            AppLog.e(TAG, "Failed to clear Room/DataStore/TokenStore: ${e.message}", e)
        }
    }
}
