import { Injectable } from '@nestjs/common';
import {
  decrypt,
  encrypt,
  generateDatabasePassword,
  generateOTP,
  generateSecureToken,
  sha256,
} from './index';

@Injectable()
export class CryptoService {
  encrypt(value: string) { return encrypt(value); }
  decrypt(value: string) { return decrypt(value); }
  sha256(value: string) { return sha256(value); }
  generateSecureToken(bytes?: number) { return generateSecureToken(bytes); }
  generateOTP() { return generateOTP(); }
  generateDatabasePassword(length?: number) { return generateDatabasePassword(length); }
}

