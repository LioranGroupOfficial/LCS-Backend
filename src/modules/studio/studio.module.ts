import { Module } from '@nestjs/common';
import { SharedHostingModule } from '../shared-hosting/shared-hosting.module';
import { StudioController } from './studio.controller';
@Module({ imports: [SharedHostingModule], controllers: [StudioController] })
export class StudioModule {}
