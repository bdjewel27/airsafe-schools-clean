package com.airsafe.schools

import com.airsafe.schools.data.local.AirSafeLocalDataSourceImpl
import com.airsafe.schools.data.local.datastore.AirSafePreferencesStore
import com.airsafe.schools.data.local.room.dao.ActivityNoteDao
import com.airsafe.schools.data.local.room.dao.DecisionDao
import com.airsafe.schools.data.local.room.dao.SensorSiteDao
import com.airsafe.schools.data.local.room.dao.UserSessionDao
import com.airsafe.schools.data.local.room.entity.ActivityNoteEntity
import com.airsafe.schools.data.local.room.entity.DecisionEntity
import com.airsafe.schools.data.local.room.entity.SensorSiteEntity
import com.airsafe.schools.data.local.room.entity.UserSessionEntity
import com.airsafe.schools.data.local.security.AesGcmCodec
import com.airsafe.schools.data.local.security.JwtTokenInspector
import com.airsafe.schools.data.local.security.KeystoreEncryptedTokenStore
import com.airsafe.schools.data.local.security.SecureKeyValueBacking
import com.airsafe.schools.data.local.security.SessionRestorationHelper
import com.airsafe.schools.data.local.security.SessionRestoreOutcome
import com.airsafe.schools.data.local.security.TokenCipher
import com.airsafe.schools.data.model.DecisionResponse
import com.airsafe.schools.data.model.UserRole
import com.airsafe.schools.data.model.UserSession
import com.google.gson.Gson
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Base64
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey

class TokenEncryptionTest {
    private val gson = Gson()

    private class JvmAesGcmTokenCipher(
        private val secretKey: SecretKey =
            KeyGenerator.getInstance("AES").apply { init(256) }.generateKey(),
    ) : TokenCipher {
        override fun encrypt(plaintext: String): String = AesGcmCodec.encryptWithKey(secretKey, plaintext)

        override fun decrypt(ciphertext: String): String? = AesGcmCodec.decryptWithKey(secretKey, ciphertext)

        override fun isEncryptedPayload(value: String?): Boolean = AesGcmCodec.isEncryptedPayload(value)
    }

    private class InMemorySecureBacking : SecureKeyValueBacking {
        val entries = linkedMapOf<String, String>()

        override fun putString(
            key: String,
            value: String,
        ) {
            entries[key] = value
        }

        override fun getString(key: String): String? = entries[key]

        override fun remove(key: String) {
            entries.remove(key)
        }

        override fun clearAll() {
            entries.clear()
        }
    }

    private class InMemoryPreferencesStore : AirSafePreferencesStore {
        val prefs = linkedMapOf<String, String>()
        private val state = MutableStateFlow<Map<String, String>>(emptyMap())

        override suspend fun saveStringPreference(
            keyName: String,
            value: String,
        ) {
            prefs[keyName] = value
            state.value = prefs.toMap()
        }

        override suspend fun getStringPreference(
            keyName: String,
            defaultValue: String?,
        ): String? = prefs[keyName] ?: defaultValue

        override fun observeStringPreference(
            keyName: String,
            defaultValue: String?,
        ): Flow<String?> = state.map { it[keyName] ?: defaultValue }

        override suspend fun getKeysWithPrefix(prefix: String): Set<String> {
            return prefs.keys.filter { it.startsWith(prefix) }.toSet()
        }

        override suspend fun removePreference(keyName: String) {
            prefs.remove(keyName)
            state.value = prefs.toMap()
        }

        override suspend fun removePreferencesWithPrefix(prefix: String) {
            prefs.keys.filter { it.startsWith(prefix) }.toList().forEach { prefs.remove(it) }
            state.value = prefs.toMap()
        }

        override suspend fun clearAll() {
            prefs.clear()
            state.value = emptyMap()
        }
    }

    private class InMemoryDecisionDao : DecisionDao {
        val rows = linkedMapOf<String, DecisionEntity>()

        override suspend fun insertDecision(decision: DecisionEntity) {
            rows[decision.schoolId] = decision
        }

        override fun insertDecisionBlocking(decision: DecisionEntity) {
            rows[decision.schoolId] = decision
        }

        override suspend fun getDecision(schoolId: String): DecisionEntity? = rows[schoolId]

        override fun getDecisionBlocking(schoolId: String): DecisionEntity? = rows[schoolId]

        override fun observeDecision(schoolId: String): Flow<DecisionEntity?> = MutableStateFlow(rows[schoolId])

        override suspend fun clearDecisions() {
            rows.clear()
        }

        override fun clearDecisionsBlocking() {
            rows.clear()
        }
    }

    private class InMemoryUserSessionDao : UserSessionDao {
        val rows = linkedMapOf<String, UserSessionEntity>()

        override suspend fun insertSession(session: UserSessionEntity) {
            rows[session.email] = session
        }

        override fun insertSessionBlocking(session: UserSessionEntity) {
            rows[session.email] = session
        }

        override suspend fun getSession(email: String): UserSessionEntity? = rows[email]

        override fun getSessionBlocking(email: String): UserSessionEntity? = rows[email]

        override fun observeSession(email: String): Flow<UserSessionEntity?> = MutableStateFlow(rows[email])

        override suspend fun getAllSessions(): List<UserSessionEntity> = rows.values.toList()

        override suspend fun clearSessions() {
            rows.clear()
        }

        override fun clearSessionsBlocking() {
            rows.clear()
        }
    }

    private class InMemorySensorSiteDao : SensorSiteDao {
        val rows = linkedMapOf<String, SensorSiteEntity>()

        override suspend fun insertSites(site: SensorSiteEntity) {
            rows[site.schoolId] = site
        }

        override fun insertSitesBlocking(site: SensorSiteEntity) {
            rows[site.schoolId] = site
        }

        override suspend fun getSites(schoolId: String): SensorSiteEntity? = rows[schoolId]

        override fun getSitesBlocking(schoolId: String): SensorSiteEntity? = rows[schoolId]

        override fun observeSites(schoolId: String): Flow<SensorSiteEntity?> = MutableStateFlow(rows[schoolId])

        override suspend fun clearSites() {
            rows.clear()
        }

        override fun clearSitesBlocking() {
            rows.clear()
        }
    }

    private class InMemoryActivityNoteDao : ActivityNoteDao {
        val rows = linkedMapOf<String, ActivityNoteEntity>()

        override suspend fun insertNotes(notes: ActivityNoteEntity) {
            rows[notes.schoolId] = notes
        }

        override fun insertNotesBlocking(notes: ActivityNoteEntity) {
            rows[notes.schoolId] = notes
        }

        override suspend fun getNotes(schoolId: String): ActivityNoteEntity? = rows[schoolId]

        override fun getNotesBlocking(schoolId: String): ActivityNoteEntity? = rows[schoolId]

        override fun observeNotes(schoolId: String): Flow<ActivityNoteEntity?> = MutableStateFlow(rows[schoolId])

        override suspend fun clearNotes() {
            rows.clear()
        }

        override fun clearNotesBlocking() {
            rows.clear()
        }
    }

    private fun createFixture(): Fixture {
        val decisionDao = InMemoryDecisionDao()
        val userSessionDao = InMemoryUserSessionDao()
        val sensorSiteDao = InMemorySensorSiteDao()
        val noteDao = InMemoryActivityNoteDao()
        val prefStore = InMemoryPreferencesStore()
        val secureBacking = InMemorySecureBacking()
        val cipher = JvmAesGcmTokenCipher()
        val encryptedStore = KeystoreEncryptedTokenStore(secureBacking, cipher)
        val localDataSource =
            AirSafeLocalDataSourceImpl(
                decisionDao = decisionDao,
                userSessionDao = userSessionDao,
                sensorSiteDao = sensorSiteDao,
                activityNoteDao = noteDao,
                preferencesStore = prefStore,
                encryptedTokenStore = encryptedStore,
            )
        return Fixture(
            decisionDao = decisionDao,
            userSessionDao = userSessionDao,
            prefStore = prefStore,
            secureBacking = secureBacking,
            cipher = cipher,
            encryptedStore = encryptedStore,
            localDataSource = localDataSource,
        )
    }

    private data class Fixture(
        val decisionDao: InMemoryDecisionDao,
        val userSessionDao: InMemoryUserSessionDao,
        val prefStore: InMemoryPreferencesStore,
        val secureBacking: InMemorySecureBacking,
        val cipher: JvmAesGcmTokenCipher,
        val encryptedStore: KeystoreEncryptedTokenStore,
        val localDataSource: AirSafeLocalDataSourceImpl,
    )

    @Test
    fun p2_07_aesGcmCipher_usesRandomizedIv_andFailsClosedOnTamperOrPlaintext() =
        runBlocking {
            val backing = InMemorySecureBacking()
            val cipher = JvmAesGcmTokenCipher()
            val store = KeystoreEncryptedTokenStore(backing, cipher)
            val jwt = "eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ0ZWFjaGVyIn0.signature123" // gitleaks:allow

            val enc1 = cipher.encrypt(jwt)
            val enc2 = cipher.encrypt(jwt)
            assertTrue(enc1.startsWith(AesGcmCodec.CIPHER_PREFIX))
            assertTrue(enc2.startsWith(AesGcmCodec.CIPHER_PREFIX))
            assertNotEquals("Randomized 12-byte GCM IV must produce distinct ciphertexts", enc1, enc2)
            assertFalse(enc1.contains(jwt))
            assertEquals(jwt, cipher.decrypt(enc1))
            assertEquals(jwt, cipher.decrypt(enc2))

            // Tampering fails closed and scrubs entry
            store.saveToken("fatema.teacher@dms.edu.bd", jwt)
            assertEquals(1, backing.entries.size)
            val entryKey = backing.entries.keys.first()
            val rawBytes = Base64.getDecoder().decode(backing.entries[entryKey]!!.removePrefix(AesGcmCodec.CIPHER_PREFIX))
            rawBytes[rawBytes.lastIndex] = (rawBytes.lastIndex.toByte().toInt() xor 0xFF).toByte()
            backing.entries[entryKey] = AesGcmCodec.CIPHER_PREFIX + Base64.getEncoder().encodeToString(rawBytes)

            assertNull("Tampered ciphertext must fail closed", store.getToken("fatema.teacher@dms.edu.bd"))
            assertFalse("Corrupt entry must be scrubbed", backing.entries.containsKey(entryKey))

            // Unprefixed legacy plaintext injected directly into secure backing is rejected
            backing.entries[entryKey] = jwt
            assertNull("Unencrypted payload must fail closed", store.getToken("fatema.teacher@dms.edu.bd"))
            assertFalse(backing.entries.containsKey(entryKey))
        }

    @Test
    fun p2_07_saveUserSession_encryptsTokenAndNeverWritesPlaintextToRoomOrDataStore() =
        runBlocking {
            val f = createFixture()
            val secretJwt = "eyJhbGciOiJSUzI1NiJ9.payload-secret.abc123signature"
            val session =
                UserSession(
                    email = "Fatema.Teacher@dms.edu.bd",
                    nameBn = "ফাতিমা",
                    nameEn = "Fatema",
                    role = UserRole.TEACHER,
                    schoolId = "school-dhaka-001",
                    schoolNameBn = "ঢাকা মডেল স্কুল",
                    schoolNameEn = "Dhaka Model School",
                    token = secretJwt,
                )

            f.localDataSource.saveUserSession(session)

            // Room row must NOT contain plaintext JWT
            val roomEntity = f.userSessionDao.getSession("fatema.teacher@dms.edu.bd")
            assertNotNull(roomEntity)
            assertFalse("Room JSON must not contain plaintext token", roomEntity!!.jsonData.contains(secretJwt))
            assertNull("Room JSON deserialized token must be null", gson.fromJson(roomEntity.jsonData, UserSession::class.java).token)

            // DataStore preference must NOT contain plaintext JWT
            val prefJson = f.prefStore.getStringPreference("cached_user_session_fatema.teacher@dms.edu.bd")
            assertNotNull(prefJson)
            assertFalse("DataStore JSON must not contain plaintext token", prefJson!!.contains(secretJwt))
            assertNull("DataStore deserialized token must be null", gson.fromJson(prefJson, UserSession::class.java).token)

            // Encrypted token store holds AES-GCM ciphertext
            assertEquals(1, f.secureBacking.entries.size)
            val storedCipher = f.secureBacking.entries.values.first()
            assertTrue(storedCipher.startsWith(AesGcmCodec.CIPHER_PREFIX))
            assertFalse(storedCipher.contains(secretJwt))

            // Round-trip retrieval reconstructs UserSession with decrypted token
            val restored = f.localDataSource.getUserSession("fatema.teacher@dms.edu.bd")
            assertNotNull(restored)
            assertEquals(secretJwt, restored!!.token)
            assertEquals(UserRole.TEACHER, restored.role)
            assertEquals("school-dhaka-001", restored.schoolId)
        }

    @Test
    fun p2_07_migrateLegacySessions_scrubsPlaintextTokensFromRoomAndDataStoreAndPreservesAuth() =
        runBlocking {
            val f = createFixture()
            val legacyRoomJwt = "legacy.room.plaintext.jwt.token"
            val legacyDataStoreJwt = "legacy.datastore.plaintext.jwt.token"

            val roomLegacySession =
                UserSession(
                    email = "rafiq.principal@dms.edu.bd",
                    nameBn = "প্রিন্সিপাল রফিক",
                    nameEn = "Principal Rafiq",
                    role = UserRole.COORDINATOR,
                    schoolId = "school-dhaka-001",
                    schoolNameBn = "ঢাকা মডেল স্কুল",
                    schoolNameEn = "Dhaka Model School",
                    token = legacyRoomJwt,
                )
            f.userSessionDao.insertSession(
                UserSessionEntity(
                    email = "rafiq.principal@dms.edu.bd",
                    jsonData = gson.toJson(roomLegacySession),
                    updatedAtMs = 1000L,
                ),
            )

            val dsLegacySession =
                UserSession(
                    email = "ds.teacher@dms.edu.bd",
                    nameBn = "শিক্ষক",
                    nameEn = "Teacher",
                    role = UserRole.TEACHER,
                    schoolId = "school-dhaka-001",
                    schoolNameBn = "ঢাকা মডেল স্কুল",
                    schoolNameEn = "Dhaka Model School",
                    token = legacyDataStoreJwt,
                )
            f.prefStore.saveStringPreference(
                "cached_user_session_ds.teacher@dms.edu.bd",
                gson.toJson(dsLegacySession),
            )

            f.localDataSource.migrateLegacySessions()

            // Plaintext tokens scrubbed from BOTH Room and DataStore
            val scrubbedRoom = f.userSessionDao.getSession("rafiq.principal@dms.edu.bd")!!.jsonData
            assertFalse(scrubbedRoom.contains(legacyRoomJwt))
            assertNull(gson.fromJson(scrubbedRoom, UserSession::class.java).token)

            val scrubbedDs = f.prefStore.getStringPreference("cached_user_session_ds.teacher@dms.edu.bd")!!
            assertFalse(scrubbedDs.contains(legacyDataStoreJwt))
            assertNull(gson.fromJson(scrubbedDs, UserSession::class.java).token)

            // Both tokens are retrievable from encrypted store
            assertEquals(legacyRoomJwt, f.localDataSource.getUserSession("rafiq.principal@dms.edu.bd")?.token)
            assertEquals(legacyDataStoreJwt, f.localDataSource.getUserSession("ds.teacher@dms.edu.bd")?.token)
            assertTrue(f.encryptedStore.hasToken("rafiq.principal@dms.edu.bd"))
            assertTrue(f.encryptedStore.hasToken("ds.teacher@dms.edu.bd"))
        }

    @Test
    fun p2_07_clearUserSessionsAndClearAll_purgeRoomDataStoreAndEncryptedTokens() =
        runBlocking {
            val f = createFixture()
            val jwt = "eyJhbGciOiJSUzI1NiJ9.logout-test.sig"
            f.localDataSource.saveUserSession(
                UserSession(
                    email = "teacher@dms.edu.bd",
                    nameBn = "শিক্ষক",
                    nameEn = "Teacher",
                    role = UserRole.TEACHER,
                    schoolId = "school-dhaka-001",
                    schoolNameBn = "ঢাকা মডেল স্কুল",
                    schoolNameEn = "Dhaka Model School",
                    token = jwt,
                ),
            )
            f.localDataSource.saveDecision(
                DecisionResponse(
                    schoolId = "school-dhaka-001",
                    decision = "PROCEED",
                    status = "GREEN",
                ),
            )

            // clearUserSessions clears Room session, DataStore session prefs, and encrypted tokens, preserving decision cache
            f.localDataSource.clearUserSessions()
            assertTrue(f.userSessionDao.getAllSessions().isEmpty())
            assertTrue(f.prefStore.getKeysWithPrefix("cached_user_session_").isEmpty())
            assertTrue(f.secureBacking.entries.isEmpty())
            assertFalse(f.encryptedStore.hasToken("teacher@dms.edu.bd"))
            assertNull(f.localDataSource.getUserSession("teacher@dms.edu.bd"))
            assertNotNull("Decision cache remains intact across session switch", f.localDataSource.getDecision("school-dhaka-001"))

            // Save again and run full logout clearAll()
            f.localDataSource.saveUserSession(
                UserSession(
                    email = "teacher@dms.edu.bd",
                    nameBn = "শিক্ষক",
                    nameEn = "Teacher",
                    role = UserRole.TEACHER,
                    schoolId = "school-dhaka-001",
                    schoolNameBn = "ঢাকা মডেল স্কুল",
                    schoolNameEn = "Dhaka Model School",
                    token = jwt,
                ),
            )
            f.localDataSource.clearAll()
            assertTrue(f.userSessionDao.getAllSessions().isEmpty())
            assertTrue(f.decisionDao.rows.isEmpty())
            assertTrue(f.prefStore.prefs.isEmpty())
            assertTrue(f.secureBacking.entries.isEmpty())
            assertNull(f.localDataSource.getUserSession("teacher@dms.edu.bd"))
        }

    private fun makeTestJwt(expEpochSeconds: Long?): String {
        val header = Base64.getUrlEncoder().withoutPadding().encodeToString("""{"alg":"HS256","typ":"JWT"}""".toByteArray())
        val payloadMap =
            if (expEpochSeconds != null) {
                """{"school_id":"school-chattogram-001","role":"COORDINATOR","exp":$expEpochSeconds}"""
            } else {
                """{"school_id":"school-chattogram-001","role":"COORDINATOR"}"""
            }
        val payload = Base64.getUrlEncoder().withoutPadding().encodeToString(payloadMap.toByteArray())
        return "$header.$payload.test_signature"
    }

    @Test
    fun p2_11_sessionPersistsAcrossSimulatedAppRestartWithEncryptedStorage() =
        runBlocking {
            val f = createFixture()
            val nowSec = 1_800_000_000L
            val validJwt = makeTestJwt(nowSec + 3600L)

            f.localDataSource.saveUserSession(
                UserSession(
                    email = "kamal.coordinator@chs.edu.bd",
                    nameBn = "কামাল হোসেন",
                    nameEn = "Kamal Hossain",
                    role = UserRole.COORDINATOR,
                    schoolId = "school-chattogram-001",
                    schoolNameBn = "চট্টগ্রাম হিলস স্কুল",
                    schoolNameEn = "Chittagong Hills School",
                    token = validJwt,
                ),
            )

            // Simulate full app restart with a fresh localDataSource backed by persisted stores
            val restartedDataSource =
                AirSafeLocalDataSourceImpl(
                    decisionDao = f.decisionDao,
                    userSessionDao = f.userSessionDao,
                    sensorSiteDao = InMemorySensorSiteDao(),
                    activityNoteDao = InMemoryActivityNoteDao(),
                    preferencesStore = f.prefStore,
                    encryptedTokenStore = KeystoreEncryptedTokenStore(f.secureBacking, f.cipher),
                )

            val outcome = SessionRestorationHelper.restoreSession(restartedDataSource, nowEpochSeconds = nowSec)
            assertTrue(outcome is SessionRestoreOutcome.Restored)
            val restored = (outcome as SessionRestoreOutcome.Restored).session
            assertEquals("kamal.coordinator@chs.edu.bd", restored.email)
            assertEquals("school-chattogram-001", restored.schoolId)
            assertEquals(UserRole.COORDINATOR, restored.role)
            assertEquals(validJwt, restored.token)

            // Room and DataStore metadata remain scrubbed of plaintext tokens
            val roomStored = gson.fromJson(f.userSessionDao.getSession("kamal.coordinator@chs.edu.bd")!!.jsonData, UserSession::class.java)
            assertNull(roomStored.token)
        }

    @Test
    fun p2_11_expiredTokenOnAppRestartClearsSessionAndRequiresLogin() =
        runBlocking {
            val f = createFixture()
            val nowSec = 1_800_000_000L
            val expiredJwt = makeTestJwt(nowSec - 120L)

            f.localDataSource.saveUserSession(
                UserSession(
                    email = "fatema.teacher@dms.edu.bd",
                    nameBn = "ফাতিমা",
                    nameEn = "Fatema",
                    role = UserRole.TEACHER,
                    schoolId = "school-dhaka-001",
                    schoolNameBn = "ঢাকা মডেল স্কুল",
                    schoolNameEn = "Dhaka Model School",
                    token = expiredJwt,
                ),
            )

            val restartedDataSource =
                AirSafeLocalDataSourceImpl(
                    decisionDao = f.decisionDao,
                    userSessionDao = f.userSessionDao,
                    sensorSiteDao = InMemorySensorSiteDao(),
                    activityNoteDao = InMemoryActivityNoteDao(),
                    preferencesStore = f.prefStore,
                    encryptedTokenStore = KeystoreEncryptedTokenStore(f.secureBacking, f.cipher),
                )

            val outcome = SessionRestorationHelper.restoreSession(restartedDataSource, nowEpochSeconds = nowSec)
            assertEquals(SessionRestoreOutcome.Expired, outcome)
            assertNull(restartedDataSource.getActiveUserSession())
            assertTrue(f.userSessionDao.getAllSessions().isEmpty())
            assertTrue(f.secureBacking.entries.isEmpty())
            assertTrue(f.prefStore.getKeysWithPrefix("active_user_session_email").isEmpty())
        }

    @Test
    fun p2_11_missingExpOrMalformedTokenFailsClosedOnRestore() =
        runBlocking {
            val f = createFixture()
            val nowSec = 1_800_000_000L
            assertTrue(JwtTokenInspector.isTokenExpired("not-a-jwt", nowSec))
            assertTrue(JwtTokenInspector.isTokenExpired(makeTestJwt(null), nowSec))

            f.localDataSource.saveUserSession(
                UserSession(
                    email = "teacher@dms.edu.bd",
                    nameBn = "শিক্ষক",
                    nameEn = "Teacher",
                    role = UserRole.TEACHER,
                    schoolId = "school-dhaka-001",
                    schoolNameBn = "ঢাকা মডেল স্কুল",
                    schoolNameEn = "Dhaka Model School",
                    token = makeTestJwt(null),
                ),
            )

            val outcome = SessionRestorationHelper.restoreSession(f.localDataSource, nowEpochSeconds = nowSec)
            assertEquals(SessionRestoreOutcome.Expired, outcome)
            assertTrue(f.secureBacking.entries.isEmpty())
        }

    @Test
    fun p2_11_upgradeWithoutActiveEmailKeyMigratesAndRestoresLatestValidSession() =
        runBlocking {
            val f = createFixture()
            val nowSec = 1_800_000_000L
            val validJwt = makeTestJwt(nowSec + 1800L)

            // Seed legacy plaintext Room session without active_user_session_email preference
            f.userSessionDao.insertSession(
                UserSessionEntity(
                    email = "rafiq.principal@dms.edu.bd",
                    jsonData =
                        gson.toJson(
                            UserSession(
                                email = "rafiq.principal@dms.edu.bd",
                                nameBn = "রফিকুল",
                                nameEn = "Rafiqul",
                                role = UserRole.COORDINATOR,
                                schoolId = "school-dhaka-001",
                                schoolNameBn = "ঢাকা মডেল স্কুল",
                                schoolNameEn = "Dhaka Model School",
                                token = validJwt,
                            ),
                        ),
                    updatedAtMs = nowSec * 1000L,
                ),
            )

            val outcome = SessionRestorationHelper.restoreSession(f.localDataSource, nowEpochSeconds = nowSec)
            assertTrue(outcome is SessionRestoreOutcome.Restored)
            val restored = (outcome as SessionRestoreOutcome.Restored).session
            assertEquals("rafiq.principal@dms.edu.bd", restored.email)
            assertEquals(validJwt, restored.token)
            assertTrue(f.encryptedStore.hasToken("rafiq.principal@dms.edu.bd"))
            assertEquals("rafiq.principal@dms.edu.bd", f.prefStore.getStringPreference("active_user_session_email"))
        }
}
