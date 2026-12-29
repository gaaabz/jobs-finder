import { contextBridge } from 'electron';
import { keepFrames } from './apply-frames';

contextBridge.executeInMainWorld({ func: keepFrames });
