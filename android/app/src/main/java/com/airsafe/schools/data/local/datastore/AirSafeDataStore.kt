package com.airsafe.schools.data.local.datastore

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.emptyPreferences
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import java.io.IOException

val Context.airSafeDataStore: DataStore<Preferences> by preferencesDataStore(name = "airsafe_preferences")

interface AirSafePreferencesStore {
    suspend fun saveStringPreference(
        keyName: String,
        value: String,
    )

    suspend fun getStringPreference(
        keyName: String,
        defaultValue: String? = null,
    ): String?

    fun observeStringPreference(
        keyName: String,
        defaultValue: String? = null,
    ): Flow<String?>

    suspend fun getKeysWithPrefix(prefix: String): Set<String>

    suspend fun removePreference(keyName: String)

    suspend fun removePreferencesWithPrefix(prefix: String)

    suspend fun clearAll()
}

class AirSafeDataStore(private val context: Context) : AirSafePreferencesStore {
    private val dataStore = context.airSafeDataStore

    override suspend fun saveStringPreference(
        keyName: String,
        value: String,
    ) {
        val prefKey = stringPreferencesKey(keyName)
        dataStore.edit { preferences ->
            preferences[prefKey] = value
        }
    }

    override suspend fun getStringPreference(
        keyName: String,
        defaultValue: String?,
    ): String? {
        val prefKey = stringPreferencesKey(keyName)
        return try {
            val preferences =
                dataStore.data
                    .catch { exception ->
                        if (exception is IOException) {
                            emit(emptyPreferences())
                        } else {
                            throw exception
                        }
                    }
                    .first()
            preferences[prefKey] ?: defaultValue
        } catch (_: Exception) {
            defaultValue
        }
    }

    override fun observeStringPreference(
        keyName: String,
        defaultValue: String?,
    ): Flow<String?> {
        val prefKey = stringPreferencesKey(keyName)
        return dataStore.data
            .catch { exception ->
                if (exception is IOException) {
                    emit(emptyPreferences())
                } else {
                    throw exception
                }
            }
            .map { preferences ->
                preferences[prefKey] ?: defaultValue
            }
    }

    override suspend fun getKeysWithPrefix(prefix: String): Set<String> {
        return try {
            val preferences =
                dataStore.data
                    .catch { exception ->
                        if (exception is IOException) {
                            emit(emptyPreferences())
                        } else {
                            throw exception
                        }
                    }
                    .first()
            preferences.asMap().keys
                .map { it.name }
                .filter { it.startsWith(prefix) }
                .toSet()
        } catch (_: Exception) {
            emptySet()
        }
    }

    override suspend fun removePreference(keyName: String) {
        val prefKey = stringPreferencesKey(keyName)
        dataStore.edit { preferences ->
            preferences.remove(prefKey)
        }
    }

    override suspend fun removePreferencesWithPrefix(prefix: String) {
        dataStore.edit { preferences ->
            val keysToRemove =
                preferences.asMap().keys
                    .filter { it.name.startsWith(prefix) }
            keysToRemove.forEach { preferences.remove(it) }
        }
    }

    override suspend fun clearAll() {
        dataStore.edit { preferences ->
            preferences.clear()
        }
    }
}
