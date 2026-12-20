import { createContext } from 'react';
import type { TaskGroupShows } from '@mindwtr/core';

export const TaskGroupShowsContext = createContext<TaskGroupShows | undefined>(undefined);
