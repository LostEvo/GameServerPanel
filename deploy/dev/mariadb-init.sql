-- `prisma migrate dev` legt eine temporäre Shadow-Datenbank an und braucht dafür CREATE/DROP DATABASE.
GRANT ALL PRIVILEGES ON *.* TO 'gsp'@'%';
FLUSH PRIVILEGES;
