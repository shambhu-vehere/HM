import { createContext, useContext, useState } from "react";

const DataGridHeaderContext = createContext({
  groupBy: "",
  setGroupBy: () => {},
  options: [],
  setOptions: () => {},
});

export function DataGridHeaderProvider({ children }) {
  const [groupBy, setGroupBy] = useState("");
  const [options, setOptions] = useState([]);
  return (
    <DataGridHeaderContext.Provider value={{ groupBy, setGroupBy, options, setOptions }}>
      {children}
    </DataGridHeaderContext.Provider>
  );
}

export function useDataGridHeader() {
  return useContext(DataGridHeaderContext);
}
