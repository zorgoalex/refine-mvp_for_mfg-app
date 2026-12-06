import React from 'react';
import { Button, Result } from 'antd';
import { getTaskBoardUrl } from '../../config/runtimeConfig';

/** Opened only by a direct visit to /task-board (the menu opens the board in a new tab): a link to the board. */
export const TaskBoardPage: React.FC = () => (
  <Result
    status="info"
    title="Доска задач"
    subTitle="Доска задач открывается в отдельной вкладке. Войдите на неё по логину и паролю ERP."
    extra={(
      <Button type="primary" href={getTaskBoardUrl()} target="_blank" rel="noopener noreferrer">
        Открыть доску задач
      </Button>
    )}
  />
);

export default TaskBoardPage;
