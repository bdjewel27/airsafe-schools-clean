package com.airsafe.schools.di

import android.content.Context
import com.airsafe.schools.data.local.security.AndroidKeystoreTokenCipher
import com.airsafe.schools.data.local.security.EncryptedTokenStore
import com.airsafe.schools.data.local.security.KeystoreEncryptedTokenStore
import com.airsafe.schools.data.local.security.TokenCipher
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import javax.inject.Singleton

@Module
@InstallIn(SingletonComponent::class)
object SecurityModule {
    @Provides
    @Singleton
    fun provideTokenCipher(): TokenCipher {
        return AndroidKeystoreTokenCipher()
    }

    @Provides
    @Singleton
    fun provideEncryptedTokenStore(
        @ApplicationContext context: Context,
        tokenCipher: TokenCipher,
    ): EncryptedTokenStore {
        return KeystoreEncryptedTokenStore(context, tokenCipher)
    }
}
